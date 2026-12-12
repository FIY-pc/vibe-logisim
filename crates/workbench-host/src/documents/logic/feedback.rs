//! Conservative combinational dependency check. A feedback path may settle
//! differently when each vector starts fresh and when the canvas is reused.
//! Keep the read-only diagnostic, but never certify such a local edit.
use crate::documents::interfaces::routing::Scene;
use std::collections::HashMap;

/// Native bit nets already join wires, splitters and tunnels. Model a part
/// as a vertex between input and output nets. This is linear in end bits,
/// including large fanout. A black box may overapproximate dependencies.
pub(super) fn possible(scene: &Scene) -> bool {
    let mut nets = HashMap::new();
    let mut edges = vec![Vec::new(); scene.components.len()];
    let mut incoming = vec![0usize; edges.len()];
    for (index, part) in scene.components.iter().enumerate() {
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
                let (from, to) = if output { (index, node) } else { (node, index) };
                edges[from].push(to);
                incoming[to] += 1;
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
