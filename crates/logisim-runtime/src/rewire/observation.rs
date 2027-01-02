//! Keep unresolved native wiring out of the operation and prove that it
//! survived both previews. Native net, bundle and wire IDs can all change.
use super::{Component, End, Point, Scene, nets, splitter};
use crate::routing::{P, point};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize)]
struct WidthError {
    points: Vec<Conflict>,
}
#[derive(Deserialize)]
struct Conflict {
    location: Point,
    width: i32,
}

#[derive(Default, PartialEq, Eq, PartialOrd, Ord)]
struct Bundle {
    invalid: bool,
    points: Vec<P>,
    segments: Vec<(P, P)>,
}

/// Unresolved terminal identities, complete diagnostic groups and the
/// physical extent of bad or unattached copper. Counts alone would let a
/// change silently trade one broken connection for another.
#[derive(Default, PartialEq)]
struct Protected {
    ends: BTreeMap<(String, u32), (P, Option<u32>)>,
    conflicts: Vec<Vec<(P, i32)>>,
    bundles: Vec<Bundle>,
}

impl Protected {
    fn contains(&self, part: &Component, end: &End) -> bool {
        self.ends.contains_key(&(part.id.clone(), end.index))
    }

    // A splitter with one invalid branch can still have independently
    // resolved bits on another branch. Only trust a complete partition:
    // each healthy bit must occur exactly once on the healthy trunk.
    // No port direction or order is inferred from the drawing.
    fn missing_bits<'a>(&self, c: &'a Component) -> Option<HashSet<&'a str>> {
        let trunk = c.ends.iter().find(|e| e.index == 0)?;
        if self.contains(c, trunk) {
            return None;
        }
        let mut remaining: HashSet<_> = nets(trunk).collect();
        if remaining.len() != trunk.bits.len() {
            return None;
        }
        let mut missing = 0;
        for branch in c.ends.iter().filter(|e| e.index != 0) {
            if self.contains(c, branch) {
                missing += branch.width? as usize;
            } else if !nets(branch).all(|n| remaining.remove(n)) {
                return None;
            }
        }
        (remaining.len() == missing).then_some(remaining)
    }
}

/// Return native bit net IDs affected by unresolved terminal widths or
/// incomplete splitter partitions. IDs belong only to this observation.
/// Callers must also handle terminals that lack a net ID altogether.
pub fn uncertain_nets(observation: &Value) -> Result<Vec<String>, String> {
    let mut nets: Vec<_> = Observation::read(observation)?
        .uncertain
        .into_iter()
        .collect();
    nets.sort_unstable();
    Ok(nets)
}

/// The checked scene and its electrical diagnostics are from one revision.
pub struct Observation {
    scene: Scene,
    pub(super) sdk_errors: bool,
    protected: Protected,
    uncertain: HashSet<String>,
}

impl std::ops::Deref for Observation {
    type Target = Scene;
    fn deref(&self) -> &Scene {
        &self.scene
    }
}

pub type Sources = BTreeMap<(String, u32), (String, u32, u32)>;
impl Observation {
    pub fn uncertain_ids(&self) -> Vec<&str> {
        let mut ids: Vec<_> = self.uncertain.iter().map(String::as_str).collect();
        ids.sort_unstable();
        ids
    }
    /// A unique, same-width, order-preserving output. Never infer a full
    /// source from a single bit or from physical proximity to a wire.
    pub fn sources(&self) -> Sources {
        let mut drivers = BTreeMap::new();
        for part in &self.components {
            if matches!(
                part.factory_class.as_str(),
                "com.cburch.logisim.circuit.SplitterFactory"
                    | "com.cburch.logisim.std.wiring.Tunnel"
            ) {
                continue;
            }
            for end in &part.ends {
                if end.direction.as_deref() == Some("input") {
                    continue;
                }
                for bit in &end.bits {
                    let Some(net) = &bit.net else { continue };
                    // Bidirectional contacts and a second driver both invalidate
                    // the bit. A later contact cannot make it unique again.
                    let source = (end.direction.as_deref() == Some("output"))
                        .then_some((&part.id, end.index, end.width, bit.bit));
                    drivers
                        .entry(net)
                        .and_modify(|d| *d = None)
                        .or_insert(source);
                }
            }
        }
        for net in &self.uncertain {
            drivers.remove(net);
        }
        let mut sources = BTreeMap::new();
        for pin in &self.components {
            for end in &pin.ends {
                let Some(width) = end.width else { continue };
                if width as usize != end.bits.len() {
                    continue;
                }
                let driver = |i: usize| {
                    drivers
                        .get(end.bits.get(i)?.net.as_ref()?)
                        .copied()
                        .flatten()
                };
                let Some((id, port, Some(bits), 0)) = driver(0) else {
                    continue;
                };
                if bits == width
                    && end.bits.iter().enumerate().all(|(i, bit)| {
                        bit.bit as usize == i && driver(i) == Some((id, port, Some(width), bit.bit))
                    })
                {
                    sources.insert((pin.id.clone(), end.index), (id.clone(), port, width));
                }
            }
        }
        sources
    }

    pub fn read(value: &Value) -> Result<Self, String> {
        let scene = Scene::read(value)?;
        let focus = &value["focus"];
        let errors: Vec<WidthError> =
            serde_json::from_value(focus["widthIncompatibilities"].clone())
                .map_err(|_| "缺少原生位宽诊断")?;
        if value["coverage"]["widthIncompatibilities"] != errors.len() {
            return Err("原生位宽诊断不完整".into());
        }
        let mut protected = Protected::default();
        let mut bad = HashSet::new();
        for error in errors {
            let mut entries = Vec::new();
            for conflict in error.points {
                bad.insert(conflict.location);
                entries.push((point(conflict.location), conflict.width));
            }
            if entries.is_empty() {
                return Err("缺少位宽冲突位置".into());
            }
            entries.sort_unstable();
            protected.conflicts.push(entries);
        }
        protected.conflicts.sort_unstable();

        let mut bundles = BTreeMap::new();
        for bundle in focus["wireBundles"].as_array().ok_or("缺少线束信息")? {
            // An ordinary loose wire has no width and no terminal net.
            let valid = bundle["valid"].as_bool().ok_or("缺少线束状态")?;
            if valid && bundle["width"].as_i64().is_some_and(|w| w > 0) {
                continue;
            }
            let points: Vec<Point> =
                serde_json::from_value(bundle["points"].clone()).map_err(|_| "缺少线束接点")?;
            if !valid {
                bad.extend(&points);
            }
            let mut points: Vec<_> = points.into_iter().map(point).collect();
            points.sort_unstable();
            let id = bundle["bundleId"].as_str().ok_or("缺少线束编号")?;
            bundles.insert(
                id,
                Bundle {
                    invalid: !valid,
                    points,
                    segments: vec![],
                },
            );
        }
        for wire in &scene.wires {
            if let Some(bundle) = bundles.get_mut(wire.bundle.as_str()) {
                let (a, b) = (point(wire.from), point(wire.to));
                bundle.segments.push((a.min(b), a.max(b)));
            }
        }
        for mut bundle in bundles.into_values() {
            bundle.segments.sort_unstable();
            protected.bundles.push(bundle);
        }
        protected.bundles.sort_unstable();

        let mut uncertain = HashSet::new();
        for c in &scene.components {
            let mut incomplete = false;
            for end in &c.ends {
                // Two pins touching without a wire can have apparently
                // complete point IDs even though the widths disagree.
                if !bad.contains(&end.location)
                    && !end.bits.is_empty()
                    && end.width == Some(end.bits.len() as u32)
                    && end
                        .bits
                        .iter()
                        .enumerate()
                        .all(|(i, b)| b.bit as usize == i && b.net.is_some())
                {
                    continue;
                }
                incomplete = true;
                protected
                    .ends
                    .insert((c.id.clone(), end.index), (point(end.location), end.width));
                uncertain.extend(nets(end).map(str::to_owned));
            }
            if incomplete && splitter(c) {
                // A broken branch may have lost its net IDs while the
                // corresponding trunk bits still appear to be undriven.
                if let Some(missing) = protected.missing_bits(c) {
                    uncertain.extend(missing.into_iter().map(str::to_owned));
                } else {
                    uncertain.extend(c.ends.iter().flat_map(nets).map(str::to_owned));
                }
            }
        }
        if value["coverage"]["invalidBundleEnds"]
            .as_u64()
            .is_none_or(|n| n > protected.ends.len() as u64)
        {
            return Err("无法确定故障线束的端口".into());
        }
        Ok(Self {
            scene,
            sdk_errors: false,
            protected,
            uncertain,
        })
    }

    pub(super) fn diagnostic(&self, desktop: &str, sdk: &str) -> String {
        if self.sdk_errors { sdk } else { desktop }.to_owned()
    }

    pub(super) fn connection_error(&self, number: usize, reason: String) -> String {
        if self.sdk_errors {
            format!("Connection {number}: {reason}")
        } else {
            format!("第 {number} 条连接：{reason}")
        }
    }

    pub(super) fn require_known(&self, part: &Component, end: &End) -> Result<(), String> {
        if self.protected.contains(part, end) || nets(end).any(|n| self.uncertain.contains(n)) {
            if self.sdk_errors {
                return Err(format!(
                    "Port {}.{} at ({}, {}) has an unresolved width or bit mapping. Check the wire widths and splitter assignments.",
                    part.id, end.index, end.location.x, end.location.y
                ));
            }
            return Err(format!(
                "端口 {}.{} ({},{}) 的位宽或逐位连接不确定",
                part.id, end.index, end.location.x, end.location.y
            ));
        }
        Ok(())
    }

    pub(super) fn preserves(&self, before: &Self) -> Result<(), String> {
        if self.protected != before.protected {
            return Err("改接会改变未确认的端口、位宽冲突或独立线段".into());
        }
        Ok(())
    }
}
