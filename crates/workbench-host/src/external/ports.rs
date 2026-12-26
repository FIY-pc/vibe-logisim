//! Only public terminals and wiring are exported, never the full native observation
//! (which includes paths, memory and library descriptors).
use super::{CHANGED, Context, Host, Result, read::page};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use vibe_circuit_document::{Document, Point, Wire};
use vibe_logisim_runtime::Native;

const UNAVAILABLE: &str = "无法取得电路的端口信息，请检查电路和组件库。";

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Ports {
    /// Private candidate ID from propose_edits(previewOnly=true). Omit for the original.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::candidate_id"
    )]
    pub(super) candidate: Option<String>,
    circuit: String,
    /// The circuit's portSnapshot remains valid across view changes.
    snapshot: String,
    /// Use the returned next cursor verbatim, including when a component spans pages.
    offset: Option<usize>,
    /// Maximum number of component or width conflict records, 1 to 100.
    limit: Option<usize>,
    /// Include wire atoms and per-bit bundles for electrical selections.
    #[serde(default)]
    wiring: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Terminal {
    index: usize,
    direction: String,
    location: Point,
    width: Option<u32>,
    semantic_role: Option<String>,
    runtime_tooltip: Option<String>,
    net_bits: Vec<Bit>,
    #[serde(skip_deserializing)]
    whole_source: Option<Source>,
}

#[derive(Serialize)]
struct Source {
    component: String,
    port: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Bit {
    bit: u32,
    net_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    uncertain: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Component {
    component_id: String,
    #[serde(default)]
    factory_class: String,
    #[serde(skip)]
    location: Option<Point>,
    #[serde(skip)]
    name: String,
    #[serde(skip)]
    group: Option<String>,
    ends: Vec<Terminal>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Conflict {
    points: Vec<ConflictPoint>,
}

#[derive(Deserialize, Serialize)]
struct ConflictPoint {
    location: Point,
    width: Option<u32>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Atom {
    wire_id: Option<String>,
    from: Point,
    to: Point,
    bundle_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Bundle {
    bundle_id: String,
    valid: bool,
    bit_nets: Vec<Bit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tunnel {
    component_id: String,
    same_label_peers: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    circuit: String,
    components: Vec<Component>,
    width_incompatibilities: Vec<Conflict>,
    #[serde(default)]
    wires: Vec<Atom>,
    #[serde(default)]
    wire_bundles: Vec<Bundle>,
    #[serde(default)]
    tunnels: Vec<Tunnel>,
    #[serde(skip)]
    segments: Vec<Wire>,
}

impl Context {
    pub(super) async fn ports(&self, host: &Host, query: Ports) -> Result<Value> {
        let (offset, limit) = page(query.offset, query.limit, &None)?;
        let name = &query.circuit;
        if query.snapshot != self.port_token(name) && query.snapshot != self.token(name) {
            return Err(super::STALE);
        }
        self.with_ports(host, name, |page| {
            page.slice(offset, limit, &query.snapshot, query.wiring)
        })
        .await
    }

    pub(super) fn port_token(&self, circuit: &str) -> String {
        vibe_circuit_document::digest(format!("{}:{}", self.lab.scope, circuit).as_bytes())
    }

    pub(super) async fn terminal(
        &self,
        host: &Host,
        name: &str,
        id: &str,
        index: usize,
    ) -> Result<Point> {
        self.with_ports(host, name, |page| {
            page.components
                .iter()
                .find(|c| c.component_id == id)
                .and_then(|part| part.ends.iter().find(|t| t.index == index))
                .map(|end| end.location)
                .ok_or("找不到该端口。")
        })
        .await
    }

    async fn with_ports<T>(
        &self,
        host: &Host,
        name: &str,
        read: impl FnOnce(&Page) -> Result<T>,
    ) -> Result<T> {
        let mut slot = self.lab.ports.lock().await;
        if slot.as_ref().is_none_or(|cached| cached.circuit != name) {
            let source = self.doc.snapshot();
            let data = {
                let mut native = host.native.lock().await;
                if native.refresh_snapshot(&source).map_err(|_| CHANGED)?
                    != self.dependencies.libraries
                {
                    return Err(CHANGED);
                }
                Page::observe(&mut native, &self.doc, name, false).await?
            };
            *slot = Some(data);
        }
        read(slot.as_ref().ok_or(UNAVAILABLE)?)
    }
}

impl Page {
    pub(super) async fn observe(
        native: &mut Native,
        doc: &Document,
        name: &str,
        selected: bool,
    ) -> Result<Self> {
        let sheet = doc
            .circuit_view(name)
            .map_err(|_| UNAVAILABLE)?
            .ok_or(UNAVAILABLE)?;
        let source = doc.snapshot();
        let mut raw = native
            .observe(&source, name)
            .await
            .map_err(|_| UNAVAILABLE)?;
        let scene = vibe_logisim_runtime::rewire::Observation::read(&raw).ok();
        let uncertain = scene.as_ref().map(|s| s.uncertain_ids());
        let sources = scene.as_ref().map(|s| s.sources()).unwrap_or_default();
        let mut data: Page =
            serde_json::from_value(raw["focus"].take()).map_err(|_| UNAVAILABLE)?;
        if data.circuit != name || (selected && uncertain.is_none()) {
            return Err(UNAVAILABLE);
        }
        let local: HashMap<_, _> = sheet
            .components
            .into_iter()
            .map(|part| (part.id.clone(), part))
            .collect();
        let builtins: HashSet<_> = source
            .libraries()
            .into_iter()
            .filter(|(_, desc)| desc.starts_with('#'))
            .map(|(id, _)| id)
            .collect();
        let groups: HashMap<_, _> = data
            .tunnels
            .drain(..)
            .filter_map(|t| {
                t.same_label_peers
                    .into_iter()
                    .min()
                    .map(|id| (t.component_id, id))
            })
            .collect();
        for part in &mut data.components {
            let definition = local.get(&part.component_id).ok_or(UNAVAILABLE)?;
            let builtin = definition
                .library
                .as_ref()
                .is_some_and(|id| builtins.contains(id));
            part.name.clone_from(&definition.name);
            part.location = Some(definition.location);
            // Never forward a JAR class name, including a component calling
            // itself Tunnel. Only the two built-in passive factories survive.
            match (builtin, part.factory_class.as_str()) {
                (true, "com.cburch.logisim.std.wiring.Tunnel") => {
                    part.group = groups.get(&part.component_id).cloned();
                }
                (true, "com.cburch.logisim.circuit.SplitterFactory") => {}
                _ => part.factory_class.clear(),
            }
            for end in &mut part.ends {
                end.whole_source = sources
                    .get(&(part.component_id.clone(), end.index as u32))
                    .map(|(id, port, _)| Source {
                        component: id.clone(),
                        port: *port,
                    });
                for bit in &mut end.net_bits {
                    bit.uncertain = uncertain.as_ref().is_none_or(|nets| {
                        bit.net_id
                            .as_ref()
                            .is_some_and(|id| nets.binary_search(&id.as_str()).is_ok())
                    });
                }
                if definition.library.is_some()
                    || end.runtime_tooltip.as_ref().is_some_and(|s| s.len() > 256)
                {
                    end.runtime_tooltip = None;
                }
                if !builtin || end.semantic_role.as_ref().is_some_and(|s| s.len() > 256) {
                    end.semantic_role = None;
                }
            }
        }
        if selected {
            data.segments = sheet.wires;
        }
        Ok(data)
    }

    pub(super) fn test_inputs<'a>(
        &self,
        requested: impl Iterator<Item = (&'a str, u32)>,
    ) -> Result<Vec<(Point, u8)>> {
        let active: HashSet<_> = self
            .components
            .iter()
            .filter(|part| part.factory_class.is_empty())
            .flat_map(|part| &part.ends)
            .filter(|end| end.direction != "input")
            .flat_map(|end| &end.net_bits)
            .filter_map(|bit| bit.net_id.as_deref())
            .collect();
        let mut used = HashSet::new();
        let mut pins = vec![];
        for (id, index) in requested {
            let component = self
                .components
                .iter()
                .find(|p| p.component_id == id)
                .ok_or(UNAVAILABLE)?;
            let end = component
                .ends
                .iter()
                .find(|p| p.index == index as usize)
                .ok_or(UNAVAILABLE)?;
            let width = end
                .width
                .filter(|n| (1..=32).contains(n))
                .ok_or(UNAVAILABLE)?;
            if self
                .components
                .iter()
                .any(|part| part.location == Some(end.location) && part.name == "Pin")
                || end.net_bits.len() != width as usize
                || (end.direction != "input" && component.factory_class.is_empty())
            {
                return Err(UNAVAILABLE);
            }
            for b in &end.net_bits {
                let key = b.net_id.as_deref().ok_or(UNAVAILABLE)?;
                if b.uncertain || active.contains(key) || !used.insert(key) {
                    return Err(UNAVAILABLE);
                }
            }
            pins.push((end.location, width as u8));
        }
        Ok(pins)
    }

    pub(super) fn slice(
        &self,
        offset: usize,
        limit: usize,
        snapshot: &str,
        wiring: bool,
    ) -> Result<Value> {
        let mut cursor = 0;
        let mut budget: usize = 58 * 1024;
        let mut items = Vec::new();
        let mut more = false;
        for part in &self.components {
            let last = cursor + part.ends.len().max(1);
            if last <= offset {
                cursor = last;
                continue;
            }
            if items.len() == limit {
                more = true;
                break;
            }
            let start = offset.saturating_sub(cursor);
            let mut ends = Vec::new();
            let mut row = json!({"componentId":part.component_id, "factoryClass":part.factory_class,
                "factoryName":part.name,"location":part.location, "tunnelGroup":part.group});
            let overhead = serde_json::to_vec(&row).map_err(|_| UNAVAILABLE)?.len() + 16;
            if overhead > budget {
                more = true;
                break;
            }
            budget -= overhead;
            for end in part.ends.iter().skip(start) {
                let size = serde_json::to_vec(end).map_err(|_| UNAVAILABLE)?.len() + 1;
                if size > budget {
                    more = true;
                    break;
                }
                budget -= size;
                ends.push(end);
            }
            if more && ends.is_empty() {
                break;
            }
            cursor += start + ends.len().max(1);
            row["ends"] = json!(ends);
            items.push(row);
            if more {
                break;
            }
        }
        // A single conflict can span a whole bus. Continue with the same
        // cursor so even a heavily broken diagram remains inspectable.
        for (index, conflict) in self.width_incompatibilities.iter().enumerate() {
            if more {
                break;
            }
            let last = cursor + conflict.points.len().max(1);
            if last <= offset {
                cursor = last;
                continue;
            }
            let start = offset.saturating_sub(cursor);
            // Two signed coordinates and an optional unsigned width fit in 96 bytes.
            let available = budget.saturating_sub(64) / 96;
            if items.len() == limit || available == 0 {
                more = true;
                break;
            }
            let stop = (start + available).min(conflict.points.len());
            let points = &conflict.points[start..stop];
            items.push(json!({"widthConflict":index,"points":points}));
            budget -= 64 + points.len() * 96;
            cursor += stop.max(1);
            more = stop < conflict.points.len();
        }
        if wiring && !more {
            let records = self
                .wires
                .iter()
                .map(|a| json!({"atom": a}))
                .chain(self.wire_bundles.iter().map(|b| json!({"bundle": b})))
                .chain(
                    self.segments
                        .iter()
                        .map(|w| json!({"segment":{"from":w.from,"to":w.to,"id":w.id}})),
                );
            let skip = offset.saturating_sub(cursor);
            if skip > self.wires.len() + self.wire_bundles.len() + self.segments.len() {
                return Err(UNAVAILABLE);
            }
            cursor += skip;
            for item in records.skip(skip) {
                let cost = serde_json::to_vec(&item).map_err(|_| UNAVAILABLE)?.len() + 1;
                if cost > budget || items.len() == limit {
                    more = true;
                    break;
                }
                items.push(item);
                budget -= cost;
                cursor += 1;
            }
        }
        if cursor < offset || (more && cursor == offset) {
            return Err(UNAVAILABLE);
        }
        Ok(
            json!({"circuit":self.circuit,"snapshot":snapshot,"items":items,
            "widthIncompatibilities":self.width_incompatibilities.len(),"next":more.then_some(cursor)}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_can_continue_inside_one_component_and_one_width_conflict() {
        let terminal = json!({"index":0,"location":{"x":1,"y":2},"direction":"input",
          "netBits":[{"bit":0,"netId":"n0"}]});
        let point = json!({"location":{"x":i32::MIN,"y":i32::MAX},"width":32});
        let data: Page = serde_json::from_value(json!({"circuit":"a",
          "components":[{"componentId":"c","ends":vec![terminal;1500]}],
          "widthIncompatibilities":[{"points":vec![point;1600]}]}))
        .unwrap();
        let mut cursor = 0;
        let (mut count, mut errors) = (0, 0);
        loop {
            let result = data.slice(cursor, 2, "a", false).unwrap();
            assert!(result.to_string().len() < 64 * 1024);
            for item in result["items"].as_array().unwrap() {
                if let Some(ends) = item["ends"].as_array() {
                    count += ends.len();
                } else {
                    assert_eq!(item["widthConflict"], 0);
                    errors += item["points"].as_array().unwrap().len();
                }
            }
            let Some(next) = result["next"].as_u64() else {
                break;
            };
            assert!(next as usize > cursor);
            cursor = next as usize;
        }
        assert_eq!((count, errors), (1500, 1600));
    }
}
