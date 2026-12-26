//! Follow the target's private path only as far as the first shared point.
//! The runtime has already split actual junctions and left plain crossings alone.
use super::{Document, Edit, End, Point, Scene};
use crate::builtin::{Nets, Terminals};
use crate::routing::{Router, on, point};
use std::collections::{BTreeSet, HashMap, HashSet};

/// Mark all cuts against one observation. Wire IDs are positional and a
/// document wire spanning a T can be referenced by more than one cut.
pub(super) struct Cuts<'a> {
    scene: &'a Scene,
    ports: HashMap<Point, usize>,
    adjacent: HashMap<Point, Vec<usize>>,
    removed: HashSet<usize>,
    ids: BTreeSet<&'a str>,
}

impl<'a> Cuts<'a> {
    pub(super) fn new(scene: &'a Scene) -> Self {
        let mut ports = HashMap::new();
        for end in scene.components.iter().flat_map(|c| &c.ends) {
            *ports.entry(end.location).or_default() += 1;
        }
        let mut adjacent = HashMap::<Point, Vec<usize>>::new();
        for (index, wire) in scene.wires.iter().enumerate() {
            adjacent.entry(wire.from).or_default().push(index);
            adjacent.entry(wire.to).or_default().push(index);
        }
        Self {
            scene,
            ports,
            adjacent,
            removed: HashSet::new(),
            ids: BTreeSet::new(),
        }
    }

    pub(super) fn detach(&mut self, at: Point) -> Result<Point, String> {
        if self.ports.get(&at).is_some_and(|&n| n > 1) {
            return Err("目标端口和其他端口重合，无法单独改接".into());
        }
        let Some(start) = self.adjacent.get(&at) else {
            return Ok(at);
        };
        let &[mut index] = start.as_slice() else {
            return Err("目标端口在分叉处，无法只改接这个端口".into());
        };
        let mut point = at;
        loop {
            if !self.removed.insert(index) {
                return Err("目标支线经过环路或与另一个目标共用导线，无法单独改接".into());
            }
            let wire = &self.scene.wires[index];
            self.ids
                .insert(wire.id.as_deref().ok_or("原生支线与文档导线无法对应")?);
            point = if wire.from == point {
                wire.to
            } else {
                wire.from
            };
            if self.ports.contains_key(&point) {
                break;
            }
            let &[a, b] = self.adjacent[&point].as_slice() else {
                break;
            };
            index = if a == index { b } else { a };
        }
        Ok(point)
    }

    pub(super) fn edits(self) -> Vec<Edit> {
        if self.removed.is_empty() {
            return Vec::new();
        }
        let mut edits = vec![Edit::Delete {
            ids: self.ids.iter().map(|&id| id.to_owned()).collect(),
        }];
        // Restore just the spans that still carry the original signal.
        for (index, wire) in self.scene.wires.iter().enumerate() {
            if !self.removed.contains(&index)
                && wire.id.as_deref().is_some_and(|id| self.ids.contains(id))
            {
                edits.push(Edit::Wire {
                    points: vec![wire.from, wire.to],
                });
            }
        }
        edits
    }
}

pub(super) fn detach_to_contact(scene: &Scene, at: Point) -> Result<(Vec<Edit>, Point), String> {
    let mut cuts = Cuts::new(scene);
    let junction = cuts.detach(at)?;
    Ok((cuts.edits(), junction))
}

/// Resolve contacts using the observed port positions, without the logical
/// joins through tunnels or splitters. A bundle ID can span distant wires.
pub(super) fn physical(doc: &Document, circuit: &str, scene: &Scene) -> Result<Nets, String> {
    let sheet = doc
        .circuit_view(circuit)
        .map_err(|e| e.to_string())?
        .ok_or("找不到电路")?;
    let parts: HashMap<_, _> = scene
        .components
        .iter()
        .map(|c| (c.id.as_str(), c))
        .collect();
    Nets::resolve(&sheet, |c| {
        let part = parts.get(c.id.as_str()).ok_or("无法确定元件的接线位置")?;
        Ok(Terminals {
            tunnel: None,
            ports: part
                .ends
                .iter()
                .map(|e| ([e.location.x, e.location.y], None))
                .collect(),
        })
    })
}

pub(super) fn check_tap(
    scene: &Scene,
    physical: &Nets,
    source: &End,
    at: Point,
) -> Result<(), String> {
    if at.x % 10 != 0 || at.y % 10 != 0 {
        return Err("分支点不在 10 单位布线网格上".into());
    }
    if scene
        .components
        .iter()
        .flat_map(|c| &c.ends)
        .any(|e| e.location == at)
    {
        return Err("分支点不能与端口重合".into());
    }
    let mut from = None;
    let mut junction = None;
    let mut arms = HashSet::new();
    let p = point(at);
    for &([x, y, u, v], net) in &physical.paint {
        let (a, b) = ((x, y), (u, v));
        if on(point(source.location), a, b) {
            from = Some(net);
        }
        if on(p, a, b) {
            // A through segment supplies two arms whether or not the file
            // split it at the junction. Never turn an X into a junction.
            if junction.replace(net).is_some_and(|other| other != net) {
                return Err("分支点位于不同导线的交叉处".into());
            }
            for q in [a, b] {
                if q != p && !arms.insert((q.0.cmp(&p.0), q.1.cmp(&p.1))) {
                    return Err("分支点有重叠导线".into());
                }
            }
        }
    }
    if !(2..=3).contains(&arms.len()) {
        return Err(format!(
            "分支点 ({},{}) 需在导线内部、折点或有空位的 T 形接点",
            at.x, at.y
        ));
    }
    if from != junction {
        return Err(format!(
            "分支点 ({},{}) 不在源端口直接相连的导线上",
            at.x, at.y
        ));
    }
    Ok(())
}

/// Start from the nearest free grid point on the output's existing copper
/// when possible. An output pin may already be boxed in by its own branches.
pub(super) fn fan_out(
    scene: &Scene,
    router: &mut Router,
    source: &End,
    target: &End,
) -> Result<Vec<Point>, String> {
    let origin = source.location;
    let Some(stem) = scene
        .wires
        .iter()
        .find(|w| w.from == origin || w.to == origin)
    else {
        return scene.route_from(router, source.location, target.location, &[], None);
    };
    let dest = target.location;
    let distance = |p: Point| p.x.abs_diff(dest.x) + p.y.abs_diff(dest.y);
    let mut taps = Vec::new();
    let mut neighbors = HashMap::<Point, Vec<Point>>::new();
    for wire in scene.wires.iter().filter(|w| w.bundle == stem.bundle) {
        let (a, b) = (wire.from, wire.to);
        neighbors.entry(a).or_default().push(b);
        neighbors.entry(b).or_default().push(a);
        // A tap in the middle of a segment must clear both ends.
        let p = if a.x.abs_diff(b.x) >= 20 {
            Point {
                x: dest.x.clamp(a.x.min(b.x) + 10, a.x.max(b.x) - 10),
                y: a.y,
            }
        } else if a.y.abs_diff(b.y) >= 20 {
            Point {
                x: a.x,
                y: dest.y.clamp(a.y.min(b.y) + 10, a.y.max(b.y) - 10),
            }
        } else {
            continue;
        };
        taps.push((p, Some((a, b))));
    }
    // A clean elbow can become a T by extending either arm toward the
    // destination. Require two real endpoints, never an inferred crossing.
    for (p, adjacent) in neighbors {
        let &[a, b] = adjacent.as_slice() else {
            continue;
        };
        let continues = |q: Point| {
            (q.x != p.x && (p.x - q.x).signum() == (dest.x - p.x).signum())
                || (q.y != p.y && (p.y - q.y).signum() == (dest.y - p.y).signum())
        };
        if a.x != b.x && a.y != b.y && (continues(a) || continues(b)) {
            taps.push((p, None));
        }
    }
    // Prefer continuing a trunk over shaving one grid cell by jogging
    // sideways from the last branch. A straight tap needs no such detour.
    taps.sort_by_key(|&(p, segment)| {
        let elbow = segment.is_none();
        let jog = if !elbow && p.x != dest.x && p.y != dest.y {
            10
        } else {
            0
        };
        (distance(p) + jog, !elbow, p.x, p.y)
    });
    // Avoid turning a plain crossing into a four-way junction. Bound both
    // geometric searches and A* retries, regardless of the size of the bus.
    for (p, segment) in taps.into_iter().take(3) {
        if scene
            .components
            .iter()
            .flat_map(|c| &c.ends)
            .any(|e| e.location == p)
            || scene
                .wires
                .iter()
                .filter(|w| on(point(p), point(w.from), point(w.to)))
                .nth(if segment.is_none() { 2 } else { 1 })
                .is_some()
        {
            continue;
        }
        if let Ok(points) = scene.route_from(router, p, target.location, &[], segment) {
            return Ok(points);
        }
    }
    scene.route_from(router, source.location, target.location, &[], None)
}
