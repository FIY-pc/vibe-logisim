//! Conservative combinational dependency check. A feedback path may settle
//! differently when each vector starts fresh and when the canvas is reused.
//! Keep the read-only diagnostic, but never certify such a local edit.
use crate::documents::interfaces::routing::{End, Scene};
use std::collections::{BTreeMap, HashMap};

/// Number of terminals per independent gate in each validated package.
pub(super) type Packages = BTreeMap<String, usize>;

/// The two runtimes agree on these 12 logic terminals. Optional GND and
/// VCC occupy the last two indices. Never infer pinout from a number alone.
pub(super) fn package(ends: &[End], name: &str, class: Option<&str>) -> Option<usize> {
    vibe_logisim_runtime::evaluation::ttl_gate_span(
        name,
        class?,
        ends.iter().map(|e| {
            (
                e.index as usize,
                e.direction.as_deref().unwrap_or_default(),
                e.width.unwrap_or(0) as usize,
            )
        }),
    )
}

/// Native bit nets already join wires, splitters and tunnels. Model a part
/// as a vertex between input and output nets. This is linear in end bits,
/// including large fanout. A black box may overapproximate dependencies.
pub(super) fn possible(scene: &Scene, packages: &Packages) -> bool {
    let mut nets = HashMap::new();
    let mut edges = Vec::new();
    let mut incoming = Vec::new();
    for part in &scene.components {
        // A connection between two gates of the same chip is not
        // feedback. The supply terminals do affect all of its gates.
        let package = packages.get(&part.id);
        let start = edges.len();
        let count = package.map_or(1, |size| 12 / size);
        edges.resize(start + count, Vec::new());
        incoming.resize(start + count, 0usize);
        for end in &part.ends {
            let output = match end.direction.as_deref() {
                Some("output") => true,
                Some("input") => false,
                _ => continue,
            };
            for net in end.bits.iter().filter_map(|bit| bit.net.as_deref()) {
                let node = *nets.entry(net).or_insert_with(|| {
                    edges.push(Vec::new());
                    incoming.push(0);
                    edges.len() - 1
                });
                let groups = match package {
                    Some(size) if end.index < 12 => {
                        let gate = end.index as usize / size;
                        gate..gate + 1
                    }
                    _ => 0..count,
                };
                for gate in groups {
                    let index = start + gate;
                    let (from, to) = if output { (index, node) } else { (node, index) };
                    edges[from].push(to);
                    incoming[to] += 1;
                }
            }
        }
    }
    let mut ready: Vec<_> = (0..incoming.len()).filter(|&n| incoming[n] == 0).collect();
    while let Some(node) = ready.pop() {
        for &to in &edges[node] {
            incoming[to] -= 1;
            if incoming[to] == 0 {
                ready.push(to);
            }
        }
    }
    incoming.into_iter().any(|count| count > 0)
}
