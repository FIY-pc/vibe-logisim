//! Connect a free input or replace its private branch. Only the complete,
//! checked edit is returned, so a rejected route leaves no partial wires.
mod batch;
pub use batch::{connect_many, route_many};
mod branch;
mod intent;
pub use intent::{RouteError, RouteIntent, route_intents};
mod insert;
pub use insert::{Insert, InsertBefore, insert_after, insert_before};
mod observation;
#[cfg(test)]
mod tests;
use crate::{
    Native,
    routing::{Component, End, Scene, assert_isolated, on, point},
};
pub use observation::{Observation, Sources, uncertain_nets};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use vibe_circuit_document::{Document, Edit, Point};

/// Explicit bends run from the tap (or source when omitted) to the receiver.
#[derive(Clone, Deserialize)]
pub struct Request {
    pub source: Terminal,
    pub target: Terminal,
    /// Branch at this point on the source's existing wire.
    #[serde(default)]
    pub tap: Option<Point>,
    #[serde(default)]
    pub via: Vec<Point>,
}

/// A component ID and zero-based native end on one definition.
#[derive(Clone, Deserialize, ts_rs::TS)]
#[serde(deny_unknown_fields)]
pub struct Terminal {
    pub component: String,
    pub port: u32,
}

impl Terminal {
    fn resolve<'a>(&self, scene: &'a Observation) -> Result<(&'a Component, &'a End), String> {
        let component = scene
            .components
            .iter()
            .find(|c| c.id == self.component)
            .ok_or_else(|| format!("找不到元件 {}", self.component))?;
        let end = component
            .ends
            .iter()
            .find(|e| e.index == self.port)
            .ok_or_else(|| format!("找不到端口 {}.{}", self.component, self.port))?;
        scene.require_known(component, end)?;
        Ok((component, end))
    }
}

async fn observe(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
) -> Result<Observation, String> {
    // The router avoids labels and text as well as electrical contacts.
    Observation::read(native.layout(&doc.snapshot(), circuit).await?)
}

fn nets(end: &End) -> impl Iterator<Item = &str> {
    // Only the source and target must be complete. Other partial ends
    // still contribute every known bit to the before/after proof.
    end.bits.iter().filter_map(|b| b.net.as_deref())
}

// A subcircuit may have the same name as a built-in component.
fn splitter(c: &Component) -> bool {
    c.factory_class == "com.cburch.logisim.circuit.SplitterFactory"
}

fn passive(c: &Component) -> bool {
    splitter(c) || c.factory_class == "com.cburch.logisim.std.wiring.Tunnel"
}

fn occupied(scene: &Scene, part: &Component, end: &End) -> bool {
    // Index only this terminal's bits, not every owner on the sheet for
    // every requested connection. Even unresolved pins occupy their point.
    let passive_end = splitter(part);
    let bits: HashSet<_> = nets(end).collect();
    for c in &scene.components {
        for other in &c.ends {
            if c.id == part.id && other.index == end.index {
                continue;
            }
            if other.location == end.location
                || (!passive_end && nets(other).any(|n| bits.contains(n)))
            {
                return true;
            }
        }
    }
    // A splitter has a passive continuation even at an empty end.
    // The driver check below covers every bit on its far side.
    scene
        .wires
        .iter()
        .any(|w| on(point(end.location), point(w.from), point(w.to)))
}

/// The only permitted change between the cut and the result is joining each
/// target bit (including its continuation through a splitter) to its source.
fn replacement<'a>(
    scene: &'a Scene,
    source: &'a End,
    target: &'a End,
) -> Result<HashMap<&'a str, &'a str>, String> {
    let moved: HashMap<_, _> = nets(target).zip(nets(source)).collect();
    if moved.len() != target.bits.len() {
        return Err("目标的不同位仍然短接".into());
    }
    let same = nets(source).eq(nets(target));
    let sources: HashSet<_> = moved.values().copied().collect();
    let mut driven = HashSet::new();
    for c in &scene.components {
        if passive(c) {
            continue;
        }
        for e in &c.ends {
            for n in nets(e) {
                if !same && moved.contains_key(n) && e.direction.as_deref() != Some("input") {
                    return Err(format!(
                        "断开后目标仍接到驱动端或双向端口 {}.{}",
                        c.id, e.index
                    ));
                }
                if sources.contains(n) {
                    match e.direction.as_deref() {
                        Some("input") => {}
                        Some("output") if driven.insert(n) => {}
                        _ => {
                            return Err(format!(
                                "新信号有多个驱动或方向不明，涉及 {}.{}",
                                c.id, e.index
                            ));
                        }
                    }
                }
            }
        }
    }
    if sources != driven {
        return Err("新信号缺少确定的驱动".into());
    }
    Ok(moved)
}

type Contacts<'a> = BTreeMap<(&'a str, u32, usize), &'a str>;
fn contacts(scene: &Scene) -> Contacts<'_> {
    let mut bits = BTreeMap::new();
    for c in &scene.components {
        for e in &c.ends {
            for bit in &e.bits {
                if let Some(net) = bit.net.as_deref() {
                    bits.insert((c.id.as_str(), e.index, bit.bit as usize), net);
                }
            }
        }
    }
    bits
}

/// Native net IDs are local to one observation. Check equivalence classes,
/// allowing only the detached group to split off and rejoin the requested bus.
fn verify(
    before: Contacts<'_>,
    cut: Contacts<'_>,
    after: Contacts<'_>,
    moved: &HashMap<&str, &str>,
) -> Result<(), String> {
    if before.len() != cut.len() || after.len() != cut.len() {
        return Err("改接会改变现有端口或位宽".into());
    }
    let mut retained = HashMap::new();
    let mut original = HashMap::new();
    let mut forward = HashMap::new();
    let mut reverse = HashMap::new();
    for (key, net) in cut {
        let old = *before.get(&key).ok_or("原端口丢失")?;
        let new = *after.get(&key).ok_or("改接后端口丢失")?;
        let expected = moved.get(net).copied().unwrap_or(net);
        if original.insert(net, old).is_some_and(|v| v != old)
            || (!moved.contains_key(net) && retained.insert(old, net).is_some_and(|v| v != net))
            || forward.insert(expected, new).is_some_and(|v| v != new)
            || reverse.insert(new, expected).is_some_and(|v| v != expected)
        {
            let (id, port, bit) = key;
            return Err(format!("改接会断开或短接其他信号，涉及 {id}.{port}[{bit}]"));
        }
    }
    Ok(())
}

/// Plan a single undoable rewire on this revision. The caller commits it with
/// Document::edit and the same revision. No preview is saved or published.
pub async fn plan(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    req: &Request,
) -> Result<Edit, String> {
    ensure(native, doc, circuit, req, Action::Replace)
        .await?
        .ok_or_else(|| "目标已经接到指定信号".into())
}

/// Add a wire from a driven output to an unused input on this definition.
/// Existing connections, even unterminated stubs, require an explicit rewire.
pub async fn connect(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    req: &Request,
) -> Result<Edit, String> {
    ensure(native, doc, circuit, req, Action::Connect)
        .await?
        .ok_or_else(|| "目标已经接到指定信号".into())
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, ts_rs::TS)]
pub enum Action {
    #[serde(rename = "connect")]
    Connect,
    #[serde(rename = "replaceInput")]
    Replace,
}

fn endpoints<'a>(
    before: &'a Observation,
    req: &Request,
    action: Action,
) -> Result<Option<(&'a End, &'a End)>, String> {
    let (src, source) = req.source.resolve(before)?;
    let (dst, target) = req.target.resolve(before)?;
    if src.id == dst.id && source.index == target.index {
        return Err("接线需要两个不同的端口".into());
    }
    if source.direction.as_deref() != Some("output") && !passive(src) {
        return Err("请选择确定的信号输出作为来源".into());
    }
    if target.direction.as_deref() != Some("input") && !splitter(dst) {
        return Err("只能改接接收端或分线器上的输入支线".into());
    }
    if source.width != target.width || target.bits.is_empty() {
        return Err("源端口和目标端口位宽不一致或未知".into());
    }
    if nets(source).eq(nets(target)) {
        replacement(before, source, target)?;
        return Ok(None);
    }
    if action == Action::Connect && occupied(before, dst, target) {
        return Err(format!(
            "目标输入 {}.{} 已占用，无法新建连接",
            dst.id, target.index
        ));
    }
    Ok(Some((source, target)))
}

fn route(
    scene: &Scene,
    router: &mut crate::routing::Router,
    req: &Request,
    source: &End,
    target: &End,
) -> Result<Vec<Point>, String> {
    if req.tap.is_none() && req.via.is_empty() {
        branch::fan_out(scene, router, source, target)
    } else {
        scene.route_from(
            router,
            req.tap.unwrap_or(source.location),
            target.location,
            &req.via,
            None,
        )
    }
}

/// Ensure a requested connection, without inventing an edit for a verified
/// existing connection. Only a correctly ordered, uniquely driven bus qualifies.
pub async fn ensure(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    req: &Request,
    action: Action,
) -> Result<Option<Edit>, String> {
    Ok(batch::checked(native, doc, circuit, &[(action, req)])
        .await?
        .map(|(edit, _)| edit))
}
