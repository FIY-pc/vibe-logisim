//! A direct edit changes an existing pure function, never the graph.
//! Follow *all* uses of its outputs in the expanded machine. In particular,
//! verifying a definition in isolation would miss a second occurrence wired
//! into a register, RAM, clock, or a frame latch.
use super::{Clocked, Index, build::Builder, design};
use logisim_core::{Arithmetic, Circuit, Component, Gate, Id, Kind};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::Revision;

pub(crate) struct OutputChange {
    circuit: Circuit,
    index: Index,
    buses: BTreeSet<usize>,
}

// Only attributes interpreted by this engine, with invariant terminals.
// Reject unknown attributes even when the importer would ignore them.
fn parameters(before: &Revision, after: &Revision) -> Option<()> {
    let name = before.attribute_sheet(after)?;
    let a = before.circuit_view(&name).ok()??;
    let b = after.circuit_view(&name).ok()??;
    if a.components.len() != b.components.len() {
        return None;
    }
    for (p, q) in a.components.iter().zip(&b.components) {
        if p.id != q.id || p.library != q.library || p.name != q.name || p.location != q.location {
            return None;
        }
        if p.attributes == q.attributes {
            continue;
        }
        p.library.as_ref()?;
        let key = match p.name.as_str() {
            "Constant" => "value",
            "Bit Extender" => "type",
            "Comparator" => "mode",
            "Shifter" => "shift",
            "XOR Gate" | "XNOR Gate" => "xor",
            _ => return None,
        };
        if key == "xor"
            && [p, q].iter().any(|part| {
                part.attributes
                    .get(key)
                    .is_some_and(|v| !matches!(v.as_str(), "1" | "odd"))
            })
        {
            return None;
        }
        if p.attributes
            .keys()
            .chain(q.attributes.keys())
            // The desktop writes explicit defaults (e.g. facing=east).
            // The expanded-component comparison also checks the resolved
            // direction and width of *each* occurrence below.
            .any(|k| {
                if k == key || p.attributes.get(k) == q.attributes.get(k) {
                    return false;
                }
                k != "facing" && (k != "width" || p.name == "Bit Extender")
            })
        {
            return None;
        }
    }
    Some(())
}

fn same_except_parameter(mut a: Component, b: &Component) -> bool {
    match a.kind {
        Kind::Constant => a.constant = b.constant,
        Kind::BitExtender => a.extension = b.extension,
        Kind::Arithmetic(Arithmetic::Comparator) => a.arithmetic.signed = b.arithmetic.signed,
        Kind::Arithmetic(Arithmetic::Shifter) => a.arithmetic.shift = b.arithmetic.shift,
        Kind::Gate(Gate::Xor | Gate::Xnor) => a.gate_options.xor_odd = b.gate_options.xor_odd,
        _ => return false,
    }
    &a == b
}

#[derive(Default)]
struct Bus {
    drivers: usize,
    blocked: bool,
    observed: bool,
    outputs: Vec<usize>,
}

fn downstream(
    circuit: &Circuit,
    bindings: &[Vec<usize>],
    changed: &BTreeSet<Id>,
    index: &Index,
) -> Option<BTreeSet<usize>> {
    let mut uses = BTreeMap::<usize, Bus>::new();
    let mut pending = vec![];
    let mut ports = bindings.iter();
    for c in &circuit.components {
        // Builder uses private tunnels only for net labels.
        if c.kind == Kind::Tunnel {
            continue;
        }
        let ends = ports.next()?;
        let mut outputs = vec![];
        for (i, &bus) in ends.iter().enumerate() {
            if c.drives_port(i) {
                uses.entry(bus).or_default().drivers += 1;
                outputs.push(bus);
            }
        }
        if changed.contains(&c.id) {
            if outputs.is_empty() {
                return None;
            }
            pending.extend(outputs.iter().map(|&bus| (bus, false)));
        }
        for (i, &bus) in ends.iter().enumerate() {
            if c.drives_port(i) {
                continue;
            }
            let edge = uses.entry(bus).or_default();
            match c.kind {
                Kind::Gate(_) | Kind::Arithmetic(_) | Kind::BitExtender | Kind::Plexer(_) => {
                    edge.outputs.extend(&outputs);
                }
                Kind::Pin if c.output => edge.observed = true,
                Kind::Led | Kind::Probe | Kind::HexDisplay => edge.observed = true,
                // Includes all ends of a splitter: another bus may be driven
                // in either direction through one of its bit contacts.
                _ => edge.blocked = true,
            }
        }
    }
    if ports.next().is_some() || pending.is_empty() {
        return None;
    }
    let mut active = BTreeSet::new();
    let mut affected = BTreeSet::new();
    while let Some((bus, done)) = pending.pop() {
        if done {
            active.remove(&bus);
            affected.insert(bus);
        } else if !affected.contains(&bus) {
            let edge = uses.get(&bus)?;
            // A dangling child input or unfinished branch provides no
            // evidence that this is a readout path.
            if edge.blocked
                || edge.drivers != 1
                || (!edge.observed && edge.outputs.is_empty())
                || !active.insert(bus)
            {
                return None;
            }
            pending.push((bus, true));
            pending.extend(edge.outputs.iter().map(|&next| (next, false)));
        }
    }
    for receiver in &index.receivers {
        if receiver.trigger.is_some()
            && receiver
                .sources
                .iter()
                .flatten()
                .any(|bus| affected.contains(bus))
        {
            return None;
        }
    }
    Some(affected)
}

impl OutputChange {
    pub(crate) fn prepare(
        before: &Revision,
        after: &Revision,
        root: &str,
        bank: Option<&str>,
    ) -> Option<Self> {
        parameters(before, after)?;
        let build = |rev: &Revision, record: bool| {
            let sheets = design::load(rev, root, bank).ok()?;
            let mut builder = Builder::default();
            if record {
                builder.bindings = Some(vec![]);
            }
            builder
                .instantiate(&sheets, root, &mut vec![], BTreeMap::new())
                .ok()?;
            Some((builder.circuit, builder.index, builder.bindings))
        };
        let (old, previous, _) = build(before, false)?;
        let (circuit, index, bindings) = build(after, true)?;
        if old.components.len() != circuit.components.len() || !previous.same_layout(&index) {
            return None;
        }
        let mut changed = BTreeSet::new();
        for (a, b) in old.components.into_iter().zip(&circuit.components) {
            if &a != b {
                if !same_except_parameter(a, b) {
                    return None;
                }
                changed.insert(b.id);
            }
        }
        let buses = downstream(&circuit, bindings.as_ref()?, &changed, &index)?;
        Some(Self {
            circuit,
            index,
            buses,
        })
    }

    pub(crate) fn affects(&self, path: &[String], id: &str, port: usize) -> bool {
        self.index
            .views
            .get(path)
            .and_then(|v| v.ports.get(id))
            .and_then(|p| p.get(port))
            .is_none_or(|bus| self.buses.contains(bus))
    }
}

impl Index {
    fn same_layout(&self, b: &Index) -> bool {
        self.views == b.views
            && self.inputs == b.inputs
            && self.three_state == b.three_state
            && self.probes == b.probes
            && self.bank_writes == b.bank_writes
            && self.displays == b.displays
            && self.instruments == b.instruments
            && self
                .screens
                .iter()
                .map(|s| s.layout())
                .eq(b.screens.iter().map(|s| s.layout()))
            && self
                .receivers
                .iter()
                .map(|r| (r.trigger, &r.sources))
                .eq(b.receivers.iter().map(|r| (r.trigger, &r.sources)))
    }
}

impl Clocked {
    /// Called only with the machine stopped at a stable boundary and exclusively
    /// owned. On any failure drop the session without publishing another frame.
    pub(crate) fn revise_outputs(&mut self, change: OutputChange) -> bool {
        if self.simulator.pending_count() != 0
            || self.simulator.limited()
            || !self.index.same_layout(&change.index)
        {
            return false;
        }
        let unaffected: Vec<_> = self
            .index
            .probes
            .keys()
            .filter(|bus| !change.buses.contains(bus))
            .map(|&bus| (bus, self.bus_value(bus)))
            .collect();
        let memories: Vec<_> = self
            .index
            .views
            .values()
            .flat_map(|v| v.rams.values())
            .map(|&(id, ..)| (id, self.simulator.memory_contents(id).cloned()))
            .collect();
        // Same physical IDs, kinds, state parameters and stable state inputs.
        // The core keeps clock phase, edge detectors, RAM and held inputs.
        self.simulator.synchronize(&change.circuit);
        self.settle().is_ok()
            && unaffected
                .iter()
                .all(|&(bus, old)| self.bus_value(bus) == old)
            && memories
                .iter()
                .all(|(id, old)| self.simulator.memory_contents(*id) == old.as_ref())
    }
}
