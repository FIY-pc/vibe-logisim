//! Route simple drags locally. Test the resulting *document* (including
//! splits on landing) before offering a route in the preview or committing.
use super::{
    Library, Nets, Point, Result, Revision, Sheet,
    nets::{At, at, point},
};
use crate::{MoveResult, WireEdit};
use std::collections::{BTreeMap, BTreeSet};

fn shift([x, y]: At, by: Point) -> Result<At> {
    Ok([
        x.checked_add(by.x).ok_or("移动超出画布范围")?,
        y.checked_add(by.y).ok_or("移动超出画布范围")?,
    ])
}

#[derive(Default)]
struct Routes {
    /// Slide a free end of a stationary segment with its pin.
    slide: BTreeSet<(usize, At)>,
    /// Keep junctions, branches and stationary pins where they were.
    links: Vec<At>,
}

impl Routes {
    fn add(edit: &mut WireEdit, a: At, b: At, horizontal: bool) {
        let corner = if horizontal {
            [b[0], a[1]]
        } else {
            [a[0], b[1]]
        };
        for (from, to) in [(a, corner), (corner, b)] {
            if from != to {
                edit.added.push((point(from), point(to)));
            }
        }
    }

    fn draw(&self, sheet: &Sheet, delta: Point, alternate: bool) -> Result<WireEdit> {
        let mut edit = WireEdit::default();
        let mut done = BTreeSet::new();
        for &(i, p) in &self.slide {
            if !done.insert(i) {
                continue;
            }
            let w = &sheet.circuit.wires[i];
            let other = if p == at(w.from) {
                at(w.to)
            } else {
                at(w.from)
            };
            let dest = if self.slide.contains(&(i, other)) {
                shift(other, delta)?
            } else {
                other
            };
            edit.removed.push(w.id.clone());
            Self::add(
                &mut edit,
                shift(p, delta)?,
                dest,
                (w.from.y == w.to.y) != alternate,
            );
        }
        for &p in &self.links {
            Self::add(&mut edit, p, shift(p, delta)?, !alternate);
        }
        Ok(edit)
    }
}

fn preserves(before: (&Sheet, &Nets), after: (&Sheet, &Nets)) -> bool {
    // A translation can change anchor-based ids but never component order.
    // Compare equivalence classes both ways. Reject splits as well as shorts.
    let mut old = BTreeMap::new();
    let mut new = BTreeMap::new();
    let (a, b) = (&before.0.circuit.components, &after.0.circuit.components);
    a.len() == b.len()
        && a.iter().zip(b).all(|(c, d)| {
            let left = &before.1.ports[&c.id];
            let right = &after.1.ports[&d.id];
            left.len() == right.len()
                && left.iter().zip(right).all(|(&u, &v)| {
                    *old.entry(u).or_insert(v) == v && *new.entry(v).or_insert(u) == u
                })
        })
}

impl Library {
    pub fn moves(
        &self,
        rev: &Revision,
        name: &str,
        ids: &[String],
        delta: Point,
        connect: bool,
    ) -> Result<MoveResult> {
        let sheet = self.sheet(rev, name)?;
        let selected = ids.iter().collect::<BTreeSet<_>>();
        let mut result = MoveResult::default();
        for c in &sheet.circuit.components {
            let part = &sheet.parts[&c.id];
            let location = if selected.contains(&c.id) {
                let moved = point(shift(at(c.location), delta)?);
                part.validate_bounds(moved)?;
                moved
            } else {
                c.location
            };
            result
                .ports
                .extend(part.at(location)?.into_iter().map(point));
        }
        if !connect || delta == (Point { x: 0, y: 0 }) {
            return Ok(result);
        }
        let before = sheet.nets()?;
        let mut routes = Routes::default();
        let moving = |k: usize| selected.contains(&sheet.circuit.wires[k].id);
        for (&p, c) in &before.points {
            let moved_pins = c
                .pins
                .iter()
                .filter(|(id, _)| selected.contains(id))
                .count();
            let moved_wires = c
                .ends
                .iter()
                .chain(&c.through)
                .filter(|&&i| moving(i))
                .count();
            let moved = moved_pins + moved_wires;
            if moved == 0 || moved == c.pins.len() + c.ends.len() + c.through.len() {
                continue;
            }
            if moved_wires == 0
                && moved_pins == c.pins.len()
                && c.through.is_empty()
                && let [k] = c.ends[..]
            {
                routes.slide.insert((k, p));
            } else {
                routes.links.push(p);
            }
        }
        for alternate in [false, true] {
            result.wires = routes.draw(&sheet, delta, alternate)?;
            let circuit = rev
                .translated_view(name, ids, delta, &result.wires, &result.ports)
                .map_err(|e| e.to_string())?
                .ok_or("找不到电路")?;
            let next = self.compile(circuit)?;
            if let Ok(after) = next.nets()
                && preserves((&sheet, &before), (&next, &after))
            {
                return Ok(result);
            }
        }
        Err("这次移动无法保持原有连接。请换个落点，或按住 Shift 拖动后手动接线。".into())
    }
}
