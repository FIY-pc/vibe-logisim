//! Electrical connectivity is computed by Logisim, including crossings,
//! splitters and tunnels. Only a closed projection of the native reply
//! leaves the desktop. A large fan-out is pageable down to one contact.
use super::{CHANGED, Context, Result, read::page};
use crate::Host;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use vibe_circuit_document::Point;
use vibe_logisim_runtime::ConnectionSeeds;

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Connections {
    /// Snapshot for this circuit from inspect_circuit.
    pub snapshot: String,
    /// Defaults to the page visible in the desktop.
    pub circuit: Option<String>,
    /// 1–16 component or wire IDs. Defaults to the visible selection on the first page.
    pub ids: Option<Vec<String>>,
    /// For later pages supply the IDs from the first response.
    pub offset: Option<usize>,
    /// Number of records, default 40 and maximum 100.
    pub limit: Option<usize>,
}

#[derive(Deserialize)]
struct Reply {
    focus: Focus,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Focus {
    components: Vec<Component>,
    bit_nets: Vec<Net>,
    wire_bundles: Vec<Bundle>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Component {
    component_id: String,
    #[serde(default)]
    partial: bool,
    ends: Vec<Port>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Port {
    index: u32,
    location: Point,
    width: Option<u32>,
    direction: String,
    semantic_role: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Net {
    net_id: String,
    contacts: Vec<Contact>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Contact {
    component_id: String,
    end_index: u32,
    bit: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bundle {
    bundle_id: String,
    valid: bool,
    width: Option<u32>,
    wire_ids: Vec<String>,
    bit_nets: Vec<Bit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bit {
    net_id: Option<String>,
    bit: u32,
}

const CHOOSE: &str = "请从这页电路选择 1–16 个不同的元件或导线。翻页时请传入原来的 ids。";
const UNAVAILABLE: &str = "无法读取这页的原生连接，请在工作台检查电路和运行环境。";

impl Context {
    pub(super) async fn connections(&self, host: &Host, query: Connections) -> Result<Value> {
        let (offset, limit) = page(query.offset, query.limit, &query.ids)?;
        let (name, circuit) = self.definition(query.circuit.as_deref(), &query.snapshot)?;
        let ids = match query.ids.as_ref() {
            Some(ids) => ids,
            None if name == self.view.circuit && offset == 0 => &self.view.selection,
            None => return Err(CHOOSE),
        };
        if ids.is_empty()
            || ids.len() > 16
            || ids.iter().collect::<BTreeSet<_>>().len() != ids.len()
        {
            return Err(CHOOSE);
        }
        let mut seeds = ConnectionSeeds::default();
        for id in ids {
            if circuit.components.iter().any(|c| c.id == *id) {
                seeds.components.push(id.clone());
            } else if circuit.wires.iter().any(|w| w.id == *id) {
                seeds.wires.push(id.clone());
            } else {
                return Err(CHOOSE);
            }
        }
        let revision = self.doc.snapshot();
        let (raw, conflicts) = {
            let mut native = host.native.lock().await;
            if native
                .refresh_dependencies(&revision)
                .map_err(|_| CHANGED)?
                != self.dependencies
            {
                return Err(CHANGED);
            }
            let raw = native
                .connections(&revision, name, &seeds)
                .await
                .map_err(|_| UNAVAILABLE)?;
            let conflicts = native
                .width_errors(&revision, &[name.to_owned()])
                .await
                .map_err(|_| UNAVAILABLE)?
                .pop()
                .flatten()
                .ok_or(UNAVAILABLE)?;
            (raw, conflicts)
        };
        let Reply { focus } = serde_json::from_str(raw.get()).map_err(|_| UNAVAILABLE)?;
        let mut items = Vec::new();
        let mut total = 0;
        let mut add = |item: &dyn Fn() -> Value| {
            if total >= offset && items.len() < limit {
                items.push(item());
            }
            total += 1;
        };
        for c in &focus.components {
            for port in &c.ends {
                add(&|| {
                    json!({"kind":"port","component":c.component_id,"partial":c.partial,
                    "port":port.index,"location":port.location,"width":port.width,
                    "direction":port.direction,"role":port.semantic_role})
                });
            }
        }
        for net in &focus.bit_nets {
            for contact in &net.contacts {
                add(&|| {
                    json!({"kind":"contact","net":net.net_id,"component":contact.component_id,
                    "port":contact.end_index,"bit":contact.bit})
                });
            }
        }
        for bundle in &focus.wire_bundles {
            for wire in &bundle.wire_ids {
                add(&|| {
                    json!({"kind":"wire","wire":wire,"bundle":bundle.bundle_id,
                    "width":bundle.width,"valid":bundle.valid})
                });
            }
            for bit in &bundle.bit_nets {
                add(&|| {
                    json!({"kind":"wireBit","bundle":bundle.bundle_id,
                    "bit":bit.bit,"net":bit.net_id})
                });
            }
        }
        Ok(json!({
            "snapshot":query.snapshot,"circuit":name,"ids":ids,
            "pageWidthConflicts":conflicts.iter().take(40).collect::<Vec<_>>(),
            "pageWidthConflictCount":conflicts.len(),
            "offset":offset,"total":total,"next": (offset.saturating_add(items.len())<total).then(|| offset+items.len()),
            "items":items,
        }))
    }
}
