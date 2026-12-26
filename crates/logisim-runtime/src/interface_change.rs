//! Plan and verify a symbol change against the actual ports of every parent.
//! Callers own their draft storage. Both must reject the whole draft on error.
use crate::{Native, Result, routing};
use routing::{Bit, Changes, Component, End, Scene, point};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Point, Revision, symbol::Symbol};

pub struct Impact {
    pub circuit: String,
    pub instances: usize,
    pub moved_ports: usize,
    pub detached_ports: usize,
}
pub struct Plan {
    pub wires: BTreeMap<String, Vec<(Point, Point)>>,
    pub impacts: Vec<Impact>,
    scenes: BTreeMap<String, (Scene, Value)>,
}
#[derive(Clone, Copy)]
pub struct InterfaceChange<'a> {
    pub before: &'a Symbol,
    pub proposed: &'a Symbol,
    pub circuit: &'a str,
    pub detached: &'a BTreeSet<String>,
}

type Correspondence = (Vec<Component>, Changes, Vec<(End, End)>);
fn correspondences(
    before: &Scene,
    after: &Scene,
    old_symbol: &Symbol,
    new_symbol: &Symbol,
    name: &str,
    circuit: &str,
    detached: &BTreeSet<String>,
) -> Result<Correspondence> {
    let mut components = after.components.clone();
    let mut lookup = BTreeMap::new();
    for (index, c) in components.iter_mut().enumerate() {
        if lookup.insert(c.key(), index).is_some() {
            return Err("有元件重叠，无法唯一核对端口".into());
        }
        for e in &mut c.ends {
            e.bits = (0..e.width.unwrap_or(0))
                .map(|bit| Bit {
                    bit,
                    net: Some(format!("new:{}:{}:{bit}", c.id, e.index)),
                })
                .collect();
        }
    }
    let mut pairs = Vec::new();
    let mut changes = BTreeMap::new();
    for old in &before.components {
        let key = old.key();
        let new_index = lookup.get(&key).copied();
        let usage = old_symbol
            .uses
            .iter()
            .find(|u| old.factory == name && u.circuit == circuit && (u.x, u.y) == key.1);
        let following = usage.and_then(|u| {
            new_symbol
                .uses
                .iter()
                .find(|n| n.circuit == u.circuit && n.x == u.x && n.y == u.y)
        });
        for end in &old.ends {
            let pin = if circuit == name && old.factory == "Pin" {
                Some(format!("{},{}", key.1.0, key.1.1))
            } else {
                usage.and_then(|u| {
                    u.ports
                        .iter()
                        .find(|(_, p)| p.index == end.index)
                        .map(|(pin, _)| pin.clone())
                })
            };
            if usage.is_some() && pin.is_none() {
                return Err("父图实例端口缺少原生 Pin 映射".into());
            }
            let target_index = if usage.is_some() {
                pin.as_ref()
                    .and_then(|pin| following.and_then(|u| u.ports.get(pin)))
                    .map(|p| p.index)
            } else {
                Some(end.index)
            };
            let next = new_index.and_then(|i| {
                target_index.and_then(|index| {
                    components[i]
                        .ends
                        .iter()
                        .position(|e| e.index == index)
                        .map(|e| (i, e))
                })
            });
            if next.is_none() || pin.as_ref().is_some_and(|pin| detached.contains(pin)) {
                changes.insert((old.id.clone(), end.index), None);
                continue;
            }
            let (ci, ei) = next.unwrap();
            let target = &mut components[ci].ends[ei];
            let actual = after.components[ci].ends[ei].clone();
            pairs.push((end.clone(), actual));
            for bit in &mut target.bits {
                if let Some(previous) = end.bits.iter().find(|old| old.bit == bit.bit) {
                    *bit = previous.clone();
                }
            }
            if target.location != end.location {
                changes.insert((old.id.clone(), end.index), Some(point(target.location)));
            }
        }
    }
    Ok((components, changes, pairs))
}
fn disconnected(
    scene: &Scene,
    before: &Symbol,
    after: &Symbol,
    name: &str,
    circuit: &str,
    detached: &BTreeSet<String>,
) -> BTreeSet<routing::Terminal> {
    let old_ids: BTreeSet<_> = before.draft.ports.iter().map(|p| p.id.as_str()).collect();
    let mut disconnected = detached.clone();
    disconnected.extend(
        after
            .draft
            .ports
            .iter()
            .filter(|p| !old_ids.contains(p.id.as_str()))
            .map(|p| p.id.clone()),
    );
    let mut terminals = BTreeSet::new();
    for c in &scene.components {
        if circuit == name
            && c.factory == "Pin"
            && disconnected.contains(&format!("{},{}", c.location.x, c.location.y))
        {
            terminals.extend(c.ends.iter().map(|e| (c.id.clone(), e.index)));
        }
        if c.factory == name
            && let Some(u) = after
                .uses
                .iter()
                .find(|u| u.circuit == circuit && u.x == c.location.x && u.y == c.location.y)
        {
            terminals.extend(
                u.ports
                    .iter()
                    .filter(|(pin, _)| disconnected.contains(*pin))
                    .map(|(_, p)| (c.id.clone(), p.index)),
            );
        }
    }
    terminals
}

impl InterfaceChange<'_> {
    pub async fn prepare(
        self,
        native: &mut Native,
        current: &Revision,
        initial: &Revision,
    ) -> Result<Plan> {
        let Self {
            before,
            proposed,
            circuit,
            detached,
        } = self;
        let mut wires = BTreeMap::new();
        let mut names = vec![circuit.to_owned()];
        for u in &before.uses {
            if !names.contains(&u.circuit) {
                names.push(u.circuit.clone());
            }
        }
        let mut scenes = BTreeMap::new();
        let mut impacts = Vec::new();
        for name in &names {
            let old_value = native.observe(current, name).await?;
            let old = Scene::read(&old_value)?;
            let after = Scene::read(&native.observe(initial, name).await?)?;
            let (components, changes, _) =
                correspondences(&old, &after, before, proposed, circuit, name, detached)?;
            let bounds_changed = components.iter().any(|component| {
                old.components
                    .iter()
                    .find(|before| before.key() == component.key())
                    .is_none_or(|before| before.bounds != component.bounds)
            });
            if !changes.is_empty() || bounds_changed {
                let segments = routing::reconnect(&old, &components, &changes)
                    .map_err(|e| format!("{name}：{e}"))?;
                if !changes.is_empty() {
                    wires.insert(name.clone(), segments);
                }
            }
            routing::assert_collision(&old, &components).map_err(|e| format!("{name}：{e}"))?;
            impacts.push(Impact {
                circuit: name.clone(),
                instances: before.uses.iter().filter(|u| u.circuit == *name).count(),
                moved_ports: changes.values().filter(|p| p.is_some()).count(),
                detached_ports: changes.values().filter(|p| p.is_none()).count(),
            });
            scenes.insert(name.clone(), (old, old_value));
        }

        Ok(Plan {
            wires,
            impacts,
            scenes,
        })
    }
    pub async fn verify(
        self,
        native: &mut Native,
        final_revision: &Revision,
        plan: &Plan,
    ) -> Result<()> {
        let Self {
            before,
            proposed,
            circuit,
            detached,
        } = self;
        let scenes = &plan.scenes;
        for name in scenes.keys() {
            let after_value = native.observe(final_revision, name).await?;
            let after = Scene::read(&after_value)?;
            let (old, old_value) = &scenes[name];
            for key in ["invalidBundleEnds", "widthIncompatibilities"] {
                if after_value["coverage"][key].as_u64().unwrap_or(0)
                    > old_value["coverage"][key].as_u64().unwrap_or(0)
                {
                    return Err(format!(
                        "{name}：接线位宽不再匹配；请同步调整电路，或为更改的端口选择「断开接线」"
                    ));
                }
            }
            let (_, _, pairs) =
                correspondences(old, &after, before, proposed, circuit, name, detached)?;
            routing::assert_connections(&pairs).map_err(|e| format!("{name}：{e}"))?;
            routing::assert_isolated(
                &after,
                &disconnected(&after, before, proposed, circuit, name, detached),
            )
            .map_err(|e| format!("{name}：{e}"))?;
        }

        Ok(())
    }
}
