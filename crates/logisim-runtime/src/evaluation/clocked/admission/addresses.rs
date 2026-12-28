//! ITA retains the previous word when an active memory's address becomes
//! undefined. The compiled memory returns X. Discover switchable sources
//! before installing a run, including those across instance boundaries.
use super::super::build::Builder;
use super::Issue;
use logisim_core::{Arithmetic, Component, Kind, Plexer, PlexerRole};
use std::collections::BTreeMap;

// Solve passive connections bit by bit. Reaching the same output through
// two splitter paths is harmless. Two distinct outputs may disagree.
#[derive(Clone, Copy, PartialEq)]
enum Drive {
    Open,
    Fixed(bool),
    Output(u32),
    Conflict,
}

impl Drive {
    fn merge(self, other: Self) -> Self {
        match (self, other) {
            (Self::Open, x) | (x, Self::Open) => x,
            (a, b) if a == b => a,
            _ => Self::Conflict,
        }
    }
}

struct Source {
    fixed: Option<u32>,
    floating: bool,
    driven: bool,
    conflict: bool,
}

impl Source {
    // ITA treats an open select or enable as active. A constant can
    // disable it just as effectively as a changing signal.
    fn can_disable(&self, active_high: bool) -> bool {
        self.driven && self.fixed.is_none_or(|v| (v != 0) != active_high)
    }
}

fn sources<'a>(
    parts: impl Iterator<Item = (&'a Component, &'a Vec<usize>)>,
    widths: &[u8],
) -> Vec<Source> {
    let mut bits: Vec<_> = widths
        .iter()
        .map(|&w| vec![Drive::Open; w as usize])
        .collect();
    let mut aliases = vec![vec![]; widths.len()];
    let mut output = 0;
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
                    aliases[trunk].push((bit as usize, branch, j));
                    aliases[branch].push((j, trunk, bit as usize));
                }
            }
            continue;
        }
        for (i, &net) in ports.iter().enumerate() {
            if !c.drives_port(i) {
                continue;
            }
            for (bit, drive) in bits[net].iter_mut().enumerate() {
                let source = match c.kind {
                    Kind::Power => Drive::Fixed(true),
                    Kind::Ground => Drive::Fixed(false),
                    Kind::Constant => Drive::Fixed(c.constant & (1 << bit) != 0),
                    _ => {
                        output += 1;
                        Drive::Output(output)
                    }
                };
                *drive = drive.merge(source);
            }
        }
    }
    let mut pending: Vec<_> = (0..widths.len())
        .filter(|&net| !aliases[net].is_empty())
        .collect();
    while let Some(net) = pending.pop() {
        for &(bit, other, to) in &aliases[net] {
            let merged = bits[other][to].merge(bits[net][bit]);
            if bits[other][to] != merged {
                bits[other][to] = merged;
                pending.push(other);
            }
        }
    }
    bits.into_iter()
        .map(|word| Source {
            fixed: word.iter().rev().try_fold(0, |n, bit| match bit {
                Drive::Fixed(level) => Some((n << 1) | u32::from(*level)),
                _ => None,
            }),
            floating: word.contains(&Drive::Open),
            driven: word.iter().any(|b| *b != Drive::Open),
            conflict: word.contains(&Drive::Conflict),
        })
        .collect()
}

fn reads_floating(c: &Component, i: usize, source: &Source) -> bool {
    match c.kind {
        // Carry and borrow default to zero. Only a fully open extra
        // operand defaults to zero for multiply and divide.
        Kind::Arithmetic(Arithmetic::Multiplier | Arithmetic::Divider) if i == 3 => source.driven,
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
    nets: &[Source],
) -> Result<(), Issue> {
    if builder.index.bank_writes.is_empty() {
        return Ok(());
    }
    let polarity: BTreeMap<_, _> = parts
        .filter(|(c, _)| c.kind == Kind::Ram)
        .map(|(c, _)| (c.id, c.memory.select_high))
        .collect();
    let mut pending = vec![];
    for view in builder.index.views.values() {
        for (key, &(id, _, _)) in &view.rams {
            // The public RAM pins include the load-controlled output,
            // unlike the internal memory behind its controlled buffer.
            let pins = &view.ports[key];
            let inactive = nets[pins[2]]
                .fixed
                .is_some_and(|v| (v != 0) != polarity[&id]);
            if inactive || nets[pins[3]].fixed == Some(0) {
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
        if nets[enable].fixed != Some(0)
            && nets[address].fixed != Some(0)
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
    let nets = sources(parts.clone(), widths);
    let mut links = vec![vec![]; widths.len()];
    let mut pending: Vec<_> = nets
        .iter()
        .enumerate()
        .filter_map(|(net, s)| s.conflict.then_some(net))
        .collect();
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
                if nets[ports[select]].can_disable(c.memory.select_high) || nets[ports[1]].floating
                {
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
                    && (!c.plexing.no_input_zero
                        || (!c.plexing.disabled_zero && nets[ports[3]].can_disable(true)))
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
                                && nets[ports[enable]].can_disable(true))
                    }
                    _ => false,
                };
                // A zero input can mask a dangling AND operand until
                // the address changes. A truly missing pin is ignored.
                let may_float = ports.iter().enumerate().any(|(i, &net)| {
                    inputs(i)
                        && nets[net].floating
                        && !builder.open_inputs.contains(&net)
                        && reads_floating(c, i, &nets[net])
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
    check_bank_data(builder, parts, &links, &nets)
}
