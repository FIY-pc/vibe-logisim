//! Reconstruct the connections in the file without changing its segments.
//! A straight two-piece run is repaired *before* splitting through wires.
//! In particular, one split run crossing an intact run is not a junction.
use super::{Kind, Point, Result, Sheet};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Bound::Excluded,
};

pub(super) type At = [i32; 2];
pub(super) fn at(p: Point) -> At {
    [p.x, p.y]
}
pub(super) fn point([x, y]: At) -> Point {
    Point { x, y }
}

#[derive(Default)]
struct Sets(Vec<usize>);

impl Sets {
    fn insert(&mut self) -> usize {
        let id = self.0.len();
        self.0.push(id);
        id
    }
    fn find(&mut self, mut a: usize) -> usize {
        while a != self.0[a] {
            self.0[a] = self.0[self.0[a]];
            a = self.0[a];
        }
        a
    }
    fn join(&mut self, a: usize, b: usize) {
        let a = self.find(a);
        let b = self.find(b);
        self.0[a.max(b)] = a.min(b);
    }
}

/// Only physical contacts are used for moving a selection. Tunnels join
/// logical networks but do not create a physical attachment.
#[derive(Default)]
pub(super) struct Contact {
    /// Collinear joins erased by the original wire reader.
    pub repaired: bool,
    pub ends: Vec<usize>,
    pub through: Vec<usize>,
    pub pins: Vec<(String, usize)>,
}

pub(crate) struct Nets {
    pub ports: BTreeMap<String, Vec<u32>>,
    pub groups: BTreeMap<String, u32>,
    /// The width of each bundle with a terminal. Zero marks a conflict,
    /// never a usable floating or zero-width signal.
    pub widths: BTreeMap<u32, u8>,
    /// Parallel to circuit.wires. Preserve the file order and wire ids.
    pub wires: Vec<u32>,
    pub dots: BTreeMap<At, u32>,
    pub paint: Vec<([i32; 4], u32)>,
    pub(super) points: BTreeMap<At, Contact>,
}

impl Sheet {
    pub fn width_errors(&self) -> Result<Vec<At>> {
        if !self.parts.values().any(|p| {
            p.spec.bits > 1
                || p.editor_ports
                    .iter()
                    .any(|port| port.width.is_some_and(|w| w > 1))
                || p.spec.interface.ports.iter().any(|p| p.bits > 1)
        }) {
            return Ok(vec![]);
        }
        let nets = self.nets()?;
        // WireWidths reports every point of an invalid bundle that has
        // a wire, including bends and remote tunnel ends, but not joins
        // that disappeared when two collinear segments were repaired.
        let invalid: BTreeSet<_> = nets
            .wires
            .iter()
            .copied()
            .filter(|n| nets.widths.get(n) == Some(&0))
            .collect();
        let mut errors = Vec::new();
        for (p, contact) in &nets.points {
            if contact.repaired {
                continue;
            }
            if contact
                .ends
                .iter()
                .any(|&i| invalid.contains(&nets.wires[i]))
                || contact
                    .pins
                    .iter()
                    .any(|(id, i)| invalid.contains(&nets.ports[id][*i]))
            {
                errors.push(*p);
            }
        }
        Ok(errors)
    }

    pub fn nets(&self) -> Result<Nets> {
        Nets::resolve(&self.circuit, |c| {
            self.parts[&c.id].terminals_at(c.location)
        })
    }
}

impl super::Part {
    pub(super) fn terminals_at(&self, location: Point) -> Result<Terminals<'_>> {
        Ok(Terminals {
            tunnel: (self.spec.kind == Kind::Tunnel).then_some(self.spec.label.as_str()),
            ports: self
                .at(location)?
                .into_iter()
                .enumerate()
                .map(|(i, p)| (p, self.declared_width(i)))
                .collect(),
        })
    }
}

/// Geometry and declared bus widths, independent of the drawing backend.
/// A probe can observe a bundle without imposing a width on it.
pub(crate) struct Terminals<'a> {
    pub tunnel: Option<&'a str>,
    pub ports: Vec<(At, Option<u8>)>,
}

impl Nets {
    pub(crate) fn resolve<'a>(
        circuit: &vibe_circuit_document::Circuit,
        terminals: impl Fn(&vibe_circuit_document::Component) -> Result<Terminals<'a>>,
    ) -> Result<Self> {
        let wires = &circuit.wires;
        let mut sets = Sets::default();
        let mut points: BTreeMap<At, Contact> = BTreeMap::new();
        let mut segments = Vec::new();
        for w in wires {
            let (a, b) = (at(w.from), at(w.to));
            if (a[0] == b[0]) == (a[1] == b[1]) {
                return Err("只支持非零长度的水平线和竖线".into());
            }
            let axis = usize::from(a[0] == b[0]);
            let id = sets.insert();
            let line = a[1 - axis];
            segments.push((axis, line, a[axis].min(b[axis]), a[axis].max(b[axis]), id));
            points.entry(a).or_default().ends.push(id);
            points.entry(b).or_default().ends.push(id);
        }
        segments.sort_unstable();
        if segments
            .windows(2)
            .any(|w| w[0].0 == w[1].0 && w[0].1 == w[1].1 && w[0].3 > w[1].2)
        {
            return Err("重叠的导线需要 Logisim 兼容运行时。".into());
        }

        let mut by_component = BTreeMap::new();
        let mut tunnels = BTreeMap::new();
        let mut declared = Vec::new();
        for c in &circuit.components {
            let part = terminals(c)?;
            let mut nodes = vec![];
            for (i, (p, width)) in part.ports.into_iter().enumerate() {
                points.entry(p).or_default().pins.push((c.id.clone(), i));
                let node = sets.insert();
                if let Some(width) = width {
                    declared.push((node, width));
                }
                if let Some(label) = part.tunnel {
                    // CircuitWires uses Java String.trim(): non-ASCII spaces are
                    // part of the electrical name, even at the edges.
                    let label = label.trim_matches(|c| c <= ' ');
                    if !label.is_empty()
                        && let Some(other) = tunnels.insert(label, node)
                    {
                        sets.join(other, node);
                    }
                }
                nodes.push(node);
            }
            by_component.insert(c.id.clone(), nodes);
        }
        let mut cuts: [BTreeMap<i32, BTreeSet<i32>>; 2] = Default::default();
        let vertical = |i: usize| wires[i].from.x == wires[i].to.x;
        for (&p, c) in &mut points {
            if c.pins.is_empty()
                && let [a, b] = c.ends[..]
                && vertical(a) == vertical(b)
            {
                c.repaired = true;
                continue;
            }
            for axis in 0..2 {
                cuts[axis].entry(p[1 - axis]).or_default().insert(p[axis]);
            }
        }
        // A live wire is drawn between consecutive contacts, which may
        // span a repaired join or stop partway along a document wire.
        // Sorted non-overlapping runs keep each open start adjacent to
        // its continuation. Never coalesce disconnected tunnel branches.
        let mut paint = Vec::with_capacity(wires.len());
        let mut from = [0; 2];
        for (axis, line, start, end, id) in segments {
            let coord = |k| if axis == 0 { [k, line] } else { [line, k] };
            if !points[&coord(start)].repaired {
                from = coord(start);
            }
            let mut draw_to = |p: At| {
                paint.push(([from[0], from[1], p[0], p[1]], id));
                from = p;
            };
            if let Some(cuts) = cuts[axis].get(&line) {
                for &k in cuts.range((Excluded(start), Excluded(end))) {
                    let p = coord(k);
                    points.get_mut(&p).unwrap().through.push(id);
                    draw_to(p);
                }
            }
            if !points[&coord(end)].repaired {
                draw_to(coord(end));
            }
        }
        let mut dots = BTreeMap::new();
        for (&p, c) in &points {
            let mut nodes = c
                .ends
                .iter()
                .chain(&c.through)
                .copied()
                .chain(c.pins.iter().map(|(name, i)| by_component[name][*i]));
            let Some(first) = nodes.next() else { continue };
            for node in nodes {
                sets.join(first, node);
            }
            let branches = c.ends.len() + 2 * c.through.len();
            if branches > 0 && branches + c.pins.len() > 2 {
                dots.insert(p, first);
            }
        }
        // Electrical nets stay distinct. An independent update region joins
        // the nets of each component for scheduling, not for propagation.
        let mut regions = Sets(sets.0.clone());
        for nodes in by_component.values() {
            for pair in nodes.windows(2) {
                regions.join(pair[0], pair[1]);
            }
        }
        let groups = by_component
            .iter()
            .map(|(id, nodes)| {
                // An instance with no pins is still a navigable region.
                let node = match nodes.first() {
                    Some(&node) => regions.find(node),
                    None => regions.insert(),
                };
                (id.clone(), node as u32)
            })
            .collect();
        let mut net = |i| sets.find(i) as u32;
        let mut widths = BTreeMap::new();
        for (node, width) in declared {
            let previous = widths.entry(net(node)).or_insert(width);
            if *previous != width {
                *previous = 0;
            }
        }
        Ok(Nets {
            groups,
            widths,
            ports: by_component
                .into_iter()
                .map(|(id, nodes)| (id, nodes.into_iter().map(&mut net).collect()))
                .collect(),
            wires: (0..wires.len()).map(&mut net).collect(),
            paint: paint.into_iter().map(|(line, i)| (line, net(i))).collect(),
            dots: dots.into_iter().map(|(p, i)| (p, net(i))).collect(),
            points,
        })
    }
}
