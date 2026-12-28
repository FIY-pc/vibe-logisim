//! ITA retains the previous word when an active memory's address becomes
//! undefined. The compiled memory returns X. Discover switchable sources
//! before installing a run, including those across instance boundaries.
use super::super::build::Builder;
use super::Issue;
use logisim_core::{Arithmetic, Component, Kind, Plexer, PlexerRole};
use std::collections::BTreeMap;

// A splitter is a passive, bitwise connection. It can carry a partially
// floating word even though every terminal reports a known bus width.
fn sources<'a>(
    parts: impl Iterator<Item = (&'a Component, &'a Vec<usize>)>,
    widths: &[u8],
) -> (Vec<bool>, Vec<bool>) {
    let mut changes = vec![false; widths.len()];
    let mut driven = vec![0u32; widths.len()];
    let mut aliases = vec![vec![]; widths.len()];
    for (c, ports) in parts {
        if c.kind == Kind::Splitter {
            let trunk = ports[0];
            for (i, &branch) in ports[1..].iter().enumerate() {
                for (j, bit) in c
                    .splitter
                    .branch_bits(c.bits, i as u8)
                    .into_iter()
                    .enumerate()
                {
                    aliases[trunk].push((1u32 << bit, branch, 1u32 << j));
                    aliases[branch].push((1u32 << j, trunk, 1u32 << bit));
                }
            }
            continue;
        }
        for (i, &net) in ports.iter().enumerate() {
            if c.drives_port(i) {
                driven[net] = u32::MAX;
                changes[net] |= !matches!(c.kind, Kind::Power | Kind::Ground | Kind::Constant);
            }
        }
    }
    let mut pending: Vec<_> = (0..widths.len())
        .filter(|&net| driven[net] != 0 && !aliases[net].is_empty())
        .collect();
    while let Some(net) = pending.pop() {
        for &(mask, other, bit) in &aliases[net] {
            if driven[net] & mask != 0
                && (driven[other] & bit == 0 || (changes[net] && !changes[other]))
            {
                driven[other] |= bit;
                changes[other] |= changes[net];
                pending.push(other);
            }
        }
    }
    let floating = driven
        .iter()
        .zip(widths)
        .map(|(word, &width)| word.trailing_ones() < u32::from(width))
        .collect();
    (changes, floating)
}

fn reads_floating(c: &Component, i: usize) -> bool {
    match c.kind {
        // Carry in, borrow in and the optional high operand default to zero.
        Kind::Arithmetic(a) => a == Arithmetic::BitAdder || i <= 2,
        Kind::Plexer(Plexer::PriorityEncoder) => false,
        Kind::Plexer(_) => c
            .plexer_logic()
            .and_then(|logic| logic.port(i))
            .is_some_and(|port| port.role != PlexerRole::Enable),
        _ => true,
    }
}

// A disabled RAM does not drive a zero. Its floating word can be selected
// by a later instruction, even if the bank is idle on power-up. Follow the
// same combinational connections as for memory addresses, stopping at
// storage. A disabled, disconnected data memory is harmless.
fn check_bank_data<'a>(
    builder: &Builder,
    parts: impl Iterator<Item = (&'a Component, &'a Vec<usize>)>,
    links: &[Vec<usize>],
) -> Result<(), Issue> {
    if builder.index.bank_writes.is_empty() {
        return Ok(());
    }
    let mut fixed = vec![None; links.len()];
    let mut polarity = BTreeMap::new();
    for (c, ports) in parts {
        match c.kind {
            Kind::Power => fixed[ports[0]] = Some(1),
            Kind::Ground => fixed[ports[0]] = Some(0),
            Kind::Constant => fixed[ports[0]] = Some(c.constant),
            Kind::Ram => {
                polarity.insert(c.id, c.memory.select_high);
            }
            _ => {}
        }
    }
    let mut pending = vec![];
    for view in builder.index.views.values() {
        for (key, &(id, _, _)) in &view.rams {
            // The public RAM pins include the load-controlled output,
            // unlike the internal memory behind its controlled buffer.
            let pins = &view.ports[key];
            let inactive = fixed[pins[2]].is_some_and(|v| (v != 0) != polarity[&id]);
            if inactive || fixed[pins[3]] == Some(0) {
                pending.push((pins[0], id));
            }
        }
    }
    if pending.is_empty() {
        return Ok(());
    }
    let mut risk = vec![None; links.len()];
    while let Some((net, id)) = pending.pop() {
        if risk[net].is_none() {
            risk[net] = Some(id);
            pending.extend(links[net].iter().map(|&next| (next, id)));
        }
    }
    for &[enable, address, data] in &builder.index.bank_writes {
        if fixed[enable] != Some(0)
            && fixed[address] != Some(0)
            && let Some(id) = risk[data]
        {
            return Err(builder.locations[&id].explain("读出端始终关闭，可能向寄存器堆写入未知值"));
        }
    }
    Ok(())
}

pub(in super::super) fn check(
    builder: &Builder,
    bindings: &[Vec<usize>],
    widths: &[u8],
) -> Result<(), Issue> {
    let parts = builder
        .circuit
        .components
        .iter()
        .filter(|c| c.kind != Kind::Tunnel)
        .zip(bindings);
    let (changes, floating) = sources(parts.clone(), widths);
    let mut links = vec![vec![]; widths.len()];
    let mut pending = vec![];
    let mut addresses = vec![];
    for (c, ports) in parts.clone() {
        let inputs = |i: usize| !c.drives_port(i);
        match c.kind {
            Kind::Pin if !c.output && c.pin.three_state => pending.push(ports[0]),
            Kind::ControlledBuffer | Kind::ControlledInverter => {
                pending.push(ports[0]);
                links[ports[1]].push(ports[0]);
            }
            Kind::Ram | Kind::Rom => {
                addresses.push((c.id, ports[1]));
                let select = if c.kind == Kind::Ram { 3 } else { 2 };
                if changes[ports[select]] {
                    pending.push(ports[0]);
                }
            }
            Kind::Splitter => {
                // Whole-bus overapproximation: any branch may
                // contribute to the trunk or receive from it.
                for &branch in &ports[1..] {
                    links[branch].push(ports[0]);
                    links[ports[0]].push(branch);
                }
            }
            Kind::Gate(_)
            | Kind::Parity(_)
            | Kind::Plexer(_)
            | Kind::BitExtender
            | Kind::Arithmetic(_) => {
                // A priority encoder may release the numeric result
                // when no input is set, even with an active enable.
                if c.kind == Kind::Plexer(Plexer::PriorityEncoder)
                    && (!c.plexing.no_input_zero || (!c.plexing.disabled_zero && changes[ports[3]]))
                {
                    pending.push(ports[0]);
                }
                let release = match c.kind {
                    Kind::Plexer(Plexer::Decoder | Plexer::Multiplexer | Plexer::Demultiplexer) => {
                        let enable = if c.kind == Kind::Plexer(Plexer::Decoder) {
                            1
                        } else {
                            2
                        };
                        c.plexing.three_state
                            || (c.plexing.enable
                                && !c.plexing.disabled_zero
                                && changes[ports[enable]])
                    }
                    _ => false,
                };
                // A zero input can mask a dangling AND operand until
                // the address changes. A truly missing pin is ignored.
                let may_float = ports.iter().enumerate().any(|(i, &net)| {
                    inputs(i)
                        && floating[net]
                        && !builder.open_inputs.contains(&net)
                        && reads_floating(c, i)
                }) || ports[1..]
                    .iter()
                    .all(|net| builder.open_inputs.contains(net));
                for (out, &dst) in ports.iter().enumerate() {
                    if inputs(out) {
                        continue;
                    }
                    if release || may_float {
                        pending.push(dst);
                    }
                    for (i, &src) in ports.iter().enumerate() {
                        if inputs(i) {
                            links[src].push(dst);
                        }
                    }
                }
            }
            // Registers retain defined words on unknown data; a
            // stored word terminates combinational propagation.
            _ => {}
        }
    }
    let mut risk = vec![false; widths.len()];
    while let Some(bus) = pending.pop() {
        if !risk[bus] {
            risk[bus] = true;
            pending.extend(&links[bus]);
        }
    }
    for (id, bus) in addresses {
        if risk[bus] {
            return Err(
                builder.locations[&id].explain("地址可能变成未知值，需由原版保留上一次读数")
            );
        }
    }
    check_bank_data(builder, parts, &links)
}
