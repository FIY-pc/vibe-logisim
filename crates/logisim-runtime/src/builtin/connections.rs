use super::{
    Facing, Kind, Nets, Part, Result, Sheet,
    nets::{at, point},
};
use crate::ConnectionSeeds;
use serde_json::{
    Value, json,
    value::{RawValue, to_raw_value},
};
use std::collections::{BTreeMap, BTreeSet};

struct Identity {
    bundle: String,
    nets: Vec<String>,
}

impl Identity {
    fn bits(&self) -> Value {
        Value::Array(
            self.nets
                .iter()
                .enumerate()
                .map(|(bit, net)| json!({"bit":bit,"netId":net}))
                .collect(),
        )
    }
}

// Use the same location-based names as the original observer so a
// selection can survive unrelated edits and a change of engine.
fn identities(
    nets: &Nets,
    focus: &BTreeSet<u32>,
    tunnels: &BTreeSet<u32>,
) -> BTreeMap<u32, Identity> {
    let mut locations: BTreeMap<u32, Vec<String>> = BTreeMap::new();
    for (&[x, y], c) in &nets.points {
        if c.repaired {
            continue;
        }
        let net = if let Some((id, index)) = c.pins.first() {
            nets.ports[id][*index]
        } else if let Some(&i) = c.ends.first() {
            nets.wires[i]
        } else {
            continue;
        };
        if focus.contains(&net) {
            locations.entry(net).or_default().push(format!("{x},{y}"));
        }
    }
    let short = |s: &str| vibe_circuit_document::digest(s.as_bytes())[..16].to_owned();
    locations
        .into_iter()
        .map(|(n, mut points)| {
            points.sort_unstable();
            let width = nets.widths.get(&n).copied().map_or(-1, i32::from);
            let bundle = format!("b:{}", short(&format!("{width}:{}", points.join(";"))));
            let nets = (0..width)
                .map(|bit| match points.as_slice() {
                    [location] if !tunnels.contains(&n) => format!("n:p:{location}#{bit}"),
                    _ => format!("n:{}", short(&format!("{bundle}#{bit}"))),
                })
                .collect();
            (n, Identity { bundle, nets })
        })
        .collect()
}

impl Part {
    // The unpainted project uses an estimated text box for tunnels.
    // The canvas instead uses font metrics when drawing a symbol.
    fn connection_bounds(&self) -> [i32; 4] {
        if vibe_circuit_document::display::definition(&self.attrs).is_some() {
            let (min, max) = (self.spec.interface.min, self.spec.interface.max);
            return [min.x, min.y, max.x - min.x, max.y - min.y];
        }
        if self.spec.kind != Kind::Tunnel {
            return self.bounds();
        }
        let width = (8 + self.spec.label.encode_utf16().count() as i32 * 6).max(18);
        match self.spec.facing {
            Facing::East => [-width, -9, width + 1, 18],
            Facing::West => [0, -9, width, 18],
            Facing::North => [-(width - 2) / 2, 0, width - 2, 20],
            Facing::South => [-(width - 2) / 2, -20, width - 2, 21],
        }
    }
}

impl Sheet {
    pub fn connections(&self, seeds: &ConnectionSeeds) -> Result<Box<RawValue>> {
        let nets = self.nets()?;
        to_raw_value(&self.describe(&nets, seeds, false)?).map_err(|e| e.to_string())
    }

    pub(super) fn describe(
        &self,
        nets: &Nets,
        seeds: &ConnectionSeeds,
        full_sheet: bool,
    ) -> Result<Value> {
        let mut full = seeds.components.iter().collect::<BTreeSet<_>>();
        if let Some((at, radius)) = seeds.point {
            for (p, c) in &nets.points {
                if (f64::from(p[0]) - f64::from(at.x)).hypot(f64::from(p[1]) - f64::from(at.y))
                    <= radius
                {
                    full.extend(c.pins.iter().map(|(id, _)| id));
                }
            }
        }
        let mut focus = BTreeSet::new();
        for &id in &full {
            focus.extend(nets.ports.get(id).ok_or("元件不存在")?.iter().copied());
        }
        let mut wanted = seeds.wires.iter().collect::<BTreeSet<_>>();
        for (w, &net) in self.circuit.wires.iter().zip(&nets.wires) {
            if wanted.remove(&w.id) {
                focus.insert(net);
            }
        }
        if !wanted.is_empty() {
            return Err("导线不存在".into());
        }
        // A splitter joins individual bits, not entire bundles. The same
        // physical bit must have the same identity from either side, even
        // when only one contact was requested.
        let aliases = crate::evaluation::clocked::splitter_aliases(
            self.parts.iter().map(|(id, p)| (id, &p.spec)),
            &nets.ports,
        );
        let roots: BTreeSet<_> = aliases
            .iter()
            .filter(|((net, _), _)| focus.contains(net))
            .map(|(_, root)| *root)
            .collect();
        for (&(net, _), root) in &aliases {
            if roots.contains(root) {
                focus.insert(net);
            }
        }
        let tunnels: BTreeSet<_> = self
            .parts
            .iter()
            .filter(|(_, part)| part.spec.kind == Kind::Tunnel)
            .map(|(id, _)| nets.ports[id][0])
            .filter(|net| focus.contains(net))
            .collect();
        let mut names = identities(nets, &focus, &tunnels);
        if names.len() != focus.len() {
            return Err("未能确认全部连接点".into());
        }
        for (&(net, bit), &(group, pos)) in &aliases {
            if (net, bit) == (group, pos) || !roots.contains(&(group, pos)) {
                continue;
            }
            if let Some(id) = names[&group].nets.get(usize::from(pos)).cloned()
                && let Some(slot) = names
                    .get_mut(&net)
                    .and_then(|v| v.nets.get_mut(usize::from(bit)))
            {
                *slot = id;
            }
        }
        let mut components = Vec::new();
        let mut contacts: BTreeMap<u32, Vec<_>> = BTreeMap::new();
        // Match observer order. Wire IDs remain in document order, while
        // terminals, bundles and bit nets have their own stable keys.
        let mut ordered: Vec<_> = self.circuit.components.iter().collect();
        ordered.sort_by_key(|c| (c.location.y, c.location.x, &c.name));
        for c in ordered {
            let part = &self.parts[&c.id];
            let partial = !full.contains(&c.id);
            let mut ends = Vec::new();
            for (index, (&net, at)) in nets.ports[&c.id]
                .iter()
                .zip(part.at(c.location)?)
                .enumerate()
            {
                if !focus.contains(&net) {
                    continue;
                }
                contacts.entry(net).or_default().push((&c.id, index, at));
                let mut end = json!({"index":index,"location":point(at),"width":part.declared_width(index),"direction":part.direction(index)});
                if let Some(site) = nets.points.get(&at) {
                    end["localOccupants"] =
                        json!(site.pins.len() + site.ends.len() + 2 * site.through.len());
                }
                if !partial {
                    end["netBits"] = if part.declared_width(index).is_some() {
                        names[&net].bits()
                    } else {
                        json!([])
                    };
                }
                if let Some(port) = part.spec.interface.ports.get(index)
                    && !port.label.is_empty()
                {
                    end["runtimeTooltip"] = port.label.clone().into();
                }
                if let Some(role) = part.editor_role(index) {
                    end["semanticRole"] = role.into();
                } else if part.spec.kind == Kind::Pin {
                    end["semanticRole"] = if part.spec.output {
                        "circuitOutput"
                    } else {
                        "circuitInput"
                    }
                    .into();
                } else if part.spec.kind == Kind::Tunnel {
                    end["semanticRole"] = format!("tunnel:{}", part.spec.label).into();
                } else if !self.legacy
                    && (c.name.ends_with(" Gate") || part.spec.kind == Kind::Constant)
                {
                    end["semanticRole"] = if index == 0 {
                        "output".into()
                    } else {
                        format!("input[{}]", index - 1).into()
                    };
                }
                if let Some(tip) = part.editor_tooltip(index) {
                    end["runtimeTooltip"] = tip.into();
                }
                ends.push(end);
            }
            if !partial || !ends.is_empty() {
                let [x, y, width, height] = if full_sheet && part.spec.kind == Kind::Tunnel {
                    part.bounds()
                } else {
                    part.connection_bounds()
                };
                let (x, y) = if part.spec.kind == Kind::Text && width == 0 {
                    (0, 0)
                } else {
                    (
                        i64::from(c.location.x) + i64::from(x),
                        i64::from(c.location.y) + i64::from(y),
                    )
                };
                let bounds = json!({"x":x,"y":y,"width":width,"height":height});
                let mut component = json!({"componentId":c.id,"factoryName":c.name,
                    "location":c.location,"bounds":bounds,"ends":ends});
                if partial {
                    component["partial"] = true.into();
                }
                if !part.spec.label.is_empty() {
                    component["selector"] = json!({"label":&part.spec.label});
                }
                if full_sheet
                    && part.spec.kind == Kind::Pin
                    && let Some([x, y, width, height]) = part.label_bounds()
                {
                    component["labelBounds"] = json!({
                        "x": i64::from(c.location.x) + i64::from(x),
                        "y": i64::from(c.location.y) + i64::from(y),
                        "width": width, "height": height
                    });
                }
                components.push(component);
            }
        }
        let mut wires = Vec::new();
        let mut bundles: BTreeMap<u32, Vec<&str>> = tunnels
            .into_iter()
            .filter(|n| full_sheet || nets.widths.get(n) != Some(&0))
            .map(|net| (net, vec![]))
            .collect();
        // A branch must stop at the first real contact, including a T in
        // the middle of a document wire. Keep its document ID on each
        // span. A repaired crossing has no through contacts.
        let mut cuts = BTreeMap::<usize, Vec<_>>::new();
        let mut unresolved = BTreeMap::<_, Vec<_>>::new();
        if full_sheet {
            for (&p, contact) in &nets.points {
                for &i in &contact.through {
                    cuts.entry(i).or_default().push(p);
                }
                // Protect the complete extent of loose or conflicting copper.
                if !contact.repaired
                    && let Some(&i) = contact.ends.first()
                {
                    let net = nets.wires[i];
                    if nets.widths.get(&net).is_none_or(|&w| w == 0) {
                        unresolved.entry(net).or_default().push(point(p));
                    }
                }
            }
        }
        for (i, (w, &net)) in self.circuit.wires.iter().zip(&nets.wires).enumerate() {
            if focus.contains(&net) && (full_sheet || nets.widths.get(&net) != Some(&0)) {
                bundles.entry(net).or_default().push(&w.id);
                let mut from = w.from;
                let mut span = |to| {
                    wires.push(
                        json!({"wireId":w.id,"bundleId":names[&net].bundle,"from":from,"to":to}),
                    );
                    from = to;
                };
                if let Some(mut points) = cuts.remove(&i) {
                    // Ordered by (x, y), independent of file direction.
                    if at(w.from) > at(w.to) {
                        points.reverse();
                    }
                    for p in points {
                        span(point(p));
                    }
                }
                span(w.to);
            }
        }
        let mut bundles: Vec<_> = bundles.into_iter().collect();
        bundles.sort_unstable_by_key(|(net, _)| &names[net].bundle);
        let bundles: Vec<_> = bundles
            .into_iter()
            .map(|(net, ids)| {
                let width = nets.widths.get(&net);
                let mut bundle = json!({"bundleId":names[&net].bundle,"valid":true,"width":width,"wireIds":ids,
                "bitNets":if width.is_some(){names[&net].bits()}else{json!([])}});
                if full_sheet && (width.is_none() || width == Some(&0)) {
                    bundle["width"] = json!(-1);
                    bundle["valid"] = json!(width.is_none());
                    bundle["points"] = json!(unresolved.remove(&net).unwrap_or_default());
                }
                bundle
            })
            .collect();
        let mut bit_nets = BTreeMap::<_, Vec<Value>>::new();
        for (net, mut ends) in contacts {
            ends.sort_unstable();
            for (bit, key) in names[&net].nets.iter().enumerate() {
                let terminals: Vec<_> = ends
                    .iter()
                    .filter(|(id, index, _)| self.parts[*id].declared_width(*index).is_some())
                    .map(|(id, index, at)| {
                        let mut contact = json!({"componentId":id,"endIndex":index,"bit":bit});
                        if full_sheet {
                            contact["location"] = json!(point(*at));
                            contact["direction"] = json!(self.parts[*id].direction(*index));
                        }
                        contact
                    })
                    .collect();
                bit_nets.entry(key).or_default().extend(terminals);
            }
        }
        let nets: Vec<_> = bit_nets
            .into_iter()
            .map(|(key, contacts)| json!({"netId":key,"contacts":contacts}))
            .collect();
        Ok(
            json!({"focus":{"components":components,"wires":wires,"wireBundles":bundles,"bitNets":nets}}),
        )
    }
}
