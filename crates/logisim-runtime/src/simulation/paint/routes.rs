//! A wire only joins contacts. The whole system of components, terminal
//! bundles, splitters and device delays must stay in place. Keep the running
//! machine and its original paint, translating only the geometry it emits.
use super::{PaintEvent, Picture, Rgba, hex};
use crate::{
    LibrarySnapshot,
    builtin::{Library, Nets, Terminals},
    evaluation::clocked::physical_wires,
    simulation::clocked::bank,
};
use std::collections::{BTreeMap, HashMap};
use vibe_circuit_document::Revision;

type Line = [i32; 4];
type Dot = [i32; 2];

fn line([x1, y1, x2, y2]: Line) -> Line {
    if (x1, y1) < (x2, y2) {
        [x1, y1, x2, y2]
    } else {
        [x2, y2, x1, y1]
    }
}

fn physical(source: &Revision, name: &str, dependencies: &LibrarySnapshot) -> Option<Nets> {
    if source.source_version()?.starts_with("2.15.") {
        return physical_wires(source, name, bank(source, dependencies).as_deref()).ok();
    }
    let (sheet, _) = Library::simulation(source, name).ok()?.root;
    Nets::resolve(&sheet.circuit, |component| {
        let p = &sheet.parts[&component.id];
        Ok(Terminals {
            tunnel: None,
            ports: p
                .at(component.location)?
                .into_iter()
                .enumerate()
                .map(|(i, at)| (at, Some(p.width(i))))
                .collect(),
        })
    })
    .ok()
}

#[derive(Debug, Default)]
struct Geometry {
    lines: Vec<Line>,
    dots: Vec<Dot>,
}

impl Geometry {
    fn draw(&self, event: &mut PaintEvent, color: Rgba) {
        let key = hex(color);
        event
            .wires
            .entry(key.clone())
            .or_default()
            .extend(self.lines.iter().flatten());
        if !self.dots.is_empty() {
            event
                .dots
                .entry(key)
                .or_default()
                .extend(self.dots.iter().flatten());
        }
    }
}

/// A bundle is identified by *all* terminal occurrences, not the first
/// matching point, wire number, tunnel label or equal current readings.
type Contacts = Vec<(String, usize)>;

fn bundles(nets: Nets) -> Option<BTreeMap<Contacts, (u8, Geometry)>> {
    let mut ends: BTreeMap<u32, Contacts> = BTreeMap::new();
    for (id, ports) in nets.ports {
        for (index, net) in ports.into_iter().enumerate() {
            ends.entry(net).or_default().push((id.clone(), index));
        }
    }
    let mut drawings: BTreeMap<_, Geometry> = BTreeMap::new();
    for (points, net) in nets.paint {
        drawings.entry(net).or_default().lines.push(line(points));
    }
    for (point, net) in nets.dots {
        drawings.get_mut(&net)?.dots.push(point);
    }
    // No unanchored copper. Adding the first wire to a floating port
    // might change a receiver's connected state even with the same value.
    let mut result = BTreeMap::new();
    for (net, drawing) in drawings {
        let width = *nets.widths.get(&net)?;
        if width == 0
            || result
                .insert(ends.remove(&net)?, (width, drawing))
                .is_some()
        {
            return None;
        }
    }
    Some(result)
}

#[derive(Debug)]
pub(crate) struct Routes {
    // A single original segment paints the replacement for its whole
    // equipotential bundle. Every other segment and dot stays private.
    lines: HashMap<Line, Line>,
    dots: HashMap<Dot, Line>,
    replacements: HashMap<Line, Geometry>,
}

impl Routes {
    pub(crate) fn between(
        loaded: &Revision,
        next: &Revision,
        name: &str,
        dependencies: &LibrarySnapshot,
    ) -> Option<Self> {
        let from = physical(loaded, name, dependencies)?;
        let to = physical(next, name, dependencies)?;
        Self::project(from, to)
    }

    fn project(from: Nets, to: Nets) -> Option<Self> {
        let mut old = bundles(from)?;
        let mut lines = HashMap::new();
        let mut dots = HashMap::new();
        let mut replacements = HashMap::new();
        for (ends, (width, shape)) in bundles(to)? {
            let (old_width, before) = old.remove(&ends)?;
            if width != old_width {
                return None;
            }
            let source = *before.lines.first()?;
            replacements.insert(source, shape);
            lines.extend(before.lines.into_iter().map(|segment| (segment, source)));
            dots.extend(before.dots.into_iter().map(|point| (point, source)));
        }
        old.is_empty().then_some(Self {
            lines,
            dots,
            replacements,
        })
    }

    pub(crate) fn matches(&self, picture: &Picture) -> bool {
        let colors: HashMap<_, _> = picture.wires.iter().map(|(&p, &c)| (line(p), c)).collect();
        self.lines.len() == colors.len()
            && colors.len() == picture.wires.len()
            && self.dots.len() == picture.dots.len()
            && self
                .lines
                .iter()
                .all(|(p, source)| colors.get(source).is_some_and(|c| Some(c) == colors.get(p)))
            && self.dots.iter().all(|(p, source)| {
                colors
                    .get(source)
                    .is_some_and(|c| Some(c) == picture.dots.get(p))
            })
    }
}

impl Picture {
    pub(super) fn wire(&self, event: &mut PaintEvent, points: Line, color: Rgba) {
        match &self.routes {
            Some(routes) => {
                if let Some(shape) = routes.replacements.get(&line(points)) {
                    shape.draw(event, color);
                }
            }
            None => event.wires.entry(hex(color)).or_default().extend(points),
        }
    }

    pub(super) fn dot(&self, event: &mut PaintEvent, point: Dot, color: Rgba) {
        if self.routes.is_none() {
            event.dots.entry(hex(color)).or_default().extend(point);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vibe_circuit_document::Document;

    fn source(version: &str, components: &str, wires: &str) -> Revision {
        let text = format!(
            r##"<project source="{version}" version="1.0"><lib desc="#Wiring" name="0"/>
            <main name="main"/><circuit name="main">{components}{wires}</circuit></project>"##
        );
        Document::from_bytes("nets.circ".into(), None, text.into_bytes(), true)
            .unwrap()
            .snapshot()
    }

    #[test]
    fn crossings_must_survive_repair_before_split() {
        let parts = r#"<comp lib="0" loc="(0,100)" name="Pin"/>
            <comp lib="0" loc="(100,0)" name="Pin"/>
            <comp lib="0" loc="(200,100)" name="Pin"><a name="output" val="true"/></comp>
            <comp lib="0" loc="(100,200)" name="Pin"><a name="output" val="true"/></comp>"#;
        let h = r#"<wire from="(0,100)" to="(200,100)"/>"#;
        let v = r#"<wire from="(100,0)" to="(100,200)"/>"#;
        let split_h =
            r#"<wire from="(0,100)" to="(100,100)"/><wire from="(100,100)" to="(200,100)"/>"#;
        let split_v =
            r#"<wire from="(100,0)" to="(100,100)"/><wire from="(100,100)" to="(100,200)"/>"#;
        for version in ["2.15.0.2", "2.16.1.4"] {
            let loaded = source(version, parts, &format!("{h}{v}"));
            let accepts = |wires: &str| {
                Routes::between(
                    &loaded,
                    &source(version, parts, wires),
                    "main",
                    &LibrarySnapshot::default(),
                )
                .is_some()
            };
            assert!(accepts(&format!("{split_h}{v}")));
            assert!(accepts(&format!("{h}{split_v}")));
            assert!(!accepts(&format!("{split_h}{split_v}")));
            assert!(!accepts(&format!(
                r#"{h}<wire from="(100,0)" to="(100,100)"/>"#
            )));
            assert!(!accepts(&format!(
                r#"{h}{v}<wire from="(130,100)" to="(150,100)"/>"#
            )));
        }
    }

    #[test]
    fn two_same_label_tunnels_are_not_one_physical_contact() {
        let parts = r#"<comp lib="0" loc="(10,20)" name="Pin"/>
            <comp lib="0" loc="(110,20)" name="Tunnel"><a name="label" val="A"/></comp>
            <comp lib="0" loc="(210,20)" name="Tunnel"><a name="label" val="A"/></comp>
            <comp lib="0" loc="(310,20)" name="Pin"><a name="output" val="true"/></comp>"#;
        let before = r#"<wire from="(10,20)" to="(110,20)"/><wire from="(210,20)" to="(310,20)"/>"#;
        let loaded = source("2.15.0.2", parts, before);
        let accepts = |wire| {
            Routes::between(
                &loaded,
                &source("2.15.0.2", parts, &format!("{before}{wire}")),
                "main",
                &LibrarySnapshot::default(),
            )
            .is_some()
        };
        assert!(accepts(r#"<wire from="(60,20)" to="(60,80)"/>"#));
        assert!(!accepts(r#"<wire from="(110,20)" to="(210,20)"/>"#));
    }

    #[test]
    fn require_the_live_picture_to_match_the_proof() {
        let parts = r#"<comp lib="0" loc="(10,20)" name="Pin"/>"#;
        let wires = r#"<wire from="(10,20)" to="(110,20)"/><wire from="(60,20)" to="(60,90)"/>"#;
        let loaded = source("2.15.0.2", parts, wires);
        let plan = Routes::between(&loaded, &loaded, "main", &LibrarySnapshot::default()).unwrap();
        let mut p = Picture::default();
        for points in [[10, 20, 60, 20], [60, 90, 60, 20], [60, 20, 110, 20]] {
            p.wires.insert(points, 0x006e00ff);
        }
        assert!(!plan.matches(&p));
        p.dots.insert([60, 20], 0x00d200ff);
        assert!(!plan.matches(&p));
        p.dots.insert([60, 20], 0x006e00ff);
        assert!(plan.matches(&p));
        p.wires.insert([10, 20, 60, 20], 0x00d200ff);
        assert!(!plan.matches(&p));
    }
}
