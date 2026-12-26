use super::{Context, Proposal, Result, Review, TITLE, picture};
use crate::{
    Host,
    api::document::{component_attributes, serialized_component},
    external::{CHANGED, Vector, timing, vectors},
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use uuid::Uuid;
use vibe_circuit_document::{Circuit, Component, Edit, Point};
use vibe_logisim_runtime::rewire;

const INVALID: &str = "请检查建议中的对象、网格坐标或属性。只可修改当前电路的已有对象。";
const LIMIT: &str =
    "请将建议拆小。每次最多删除 32 段线、新增 64 段线、调整 12 个元件、核对 16 组输入。";
const NO_CHANGE: &str = "建议没有产生可审阅的变化。";
const UNSUPPORTED: &str = "不支持这项属性或元件，请检查名称、数值和适用范围。";

/// One patch to the visible circuit.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Propose {
    /// Prepare a private candidate for experiments. Only finish_preview(submit) offers it to the user.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) preview_only: bool,
    /// Snapshot of the visible circuit from inspect_circuit.
    snapshot: String,
    /// Explain the problem and intended change in one line for the user.
    reason: String,
    /// Replace one input branch by its source and target port IDs. Send alone
    /// or with checks, never together with explicit wires or attributes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    replace_input: Option<Connection>,
    /// Existing wire segment IDs to remove together, before any additions.
    #[serde(default)]
    remove_wires: Vec<String>,
    /// New orthogonal paths. Each path is a list of [x,y] points on a 10-unit grid.
    #[serde(default)]
    wires: Vec<Vec<[i32; 2]>>,
    /// At most one entry per existing built-in component.
    #[serde(default)]
    attributes: Vec<Attributes>,
    /// Optional input/output expectations to compare before and after. Up to 16 rows.
    #[serde(default)]
    vectors: Vec<Vector>,
    /// Optional isolated timing comparison using the sequence from check_timing.
    /// Up to four ports, 16 events and 16 assertions. Each port needs an expectation.
    #[serde(default)]
    sequence: Option<timing::Sequence>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Connection {
    source: Endpoint,
    target: Endpoint,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Endpoint {
    component: String,
    /// Zero-based terminal index from trace_connections.
    port: u32,
}

impl From<Endpoint> for rewire::Terminal {
    fn from(value: Endpoint) -> Self {
        Self {
            component: value.component,
            port: value.port,
        }
    }
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Attributes {
    component: String,
    /// Supported keys when applicable: label, facing, Pin threeState, gate inputs, Constant value, Register trigger (rising/falling).
    values: BTreeMap<String, String>,
}

#[derive(Serialize)]
pub(super) struct Segment {
    pub from: Point,
    pub to: Point,
}

#[derive(Serialize)]
pub(super) struct Property {
    component: String,
    pub part: String,
    pub at: Point,
    pub name: String,
    from: Option<String>,
    to: String,
}

#[derive(Serialize, Default)]
pub(super) struct Delta {
    pub removed: Vec<Segment>,
    pub added: Vec<Segment>,
    pub attributes: Vec<Property>,
}

fn safe_text(s: &str, max: usize) -> bool {
    s.chars().count() <= max && !s.chars().any(|c| {
        c.is_control()
            || matches!(u32::from(c), 0x2028..=0x202e | 0x2066..=0x2069 | 0x200e..=0x200f | 0x061c)
    })
}

fn allowed(component: &Component, key: &str, value: &str) -> bool {
    let part = component.name.as_str();
    match key {
        "label" => safe_text(value, 80),
        "facing" => matches!(value, "east" | "west" | "south" | "north"),
        "trigger" => part == "Register" && matches!(value, "rising" | "falling"),
        "threeState" => part == "Pin" && matches!(value, "true" | "false"),
        "inputs" => {
            part.ends_with(" Gate") && value.parse::<u32>().is_ok_and(|n| (2..=32).contains(&n))
        }
        "value" => {
            part == "Constant"
                && !value.is_empty()
                && value.len() <= 10
                && value
                    .strip_prefix("0x")
                    .unwrap_or(value)
                    .chars()
                    .all(|c| c.is_ascii_hexdigit())
        }
        _ => false,
    }
}

impl Propose {
    fn validate(&self, circuit: &Circuit) -> Result<()> {
        if self.reason.trim().is_empty() || !safe_text(&self.reason, 180) {
            return Err("请用一行不超过 180 字的文字说明改动原因。");
        }
        if self.remove_wires.len() > 32
            || self.attributes.len() > 12
            || self.vectors.len() > 16
            || self.wires.len() > 64
            || self
                .wires
                .iter()
                .map(|p| p.len().saturating_sub(1))
                .sum::<usize>()
                > 64
        {
            return Err(LIMIT);
        }
        let explicit =
            !(self.wires.is_empty() && self.attributes.is_empty() && self.remove_wires.is_empty());
        if self.replace_input.is_some() && explicit {
            return Err(INVALID);
        }
        if self.replace_input.is_none() && !explicit {
            return Err(NO_CHANGE);
        }
        let mut seen = BTreeSet::new();
        for id in &self.remove_wires {
            if !seen.insert(id) || !circuit.wires.iter().any(|w| &w.id == id) {
                return Err(INVALID);
            }
        }
        for update in &self.attributes {
            if !seen.insert(&update.component) || update.values.is_empty() {
                return Err(INVALID);
            }
            let c = circuit
                .components
                .iter()
                .find(|c| c.id == update.component)
                .ok_or(INVALID)?;
            // The ID of stacked components can change when their properties
            // change. Never guess which instance a later entry refers to.
            if circuit
                .components
                .iter()
                .filter(|p| p.location == c.location)
                .count()
                != 1
                || update.values.iter().any(|(k, v)| !allowed(c, k, v))
            {
                return Err(UNSUPPORTED);
            }
        }
        for path in &self.wires {
            if path.len() < 2
                || path
                    .iter()
                    .flatten()
                    .any(|n| n % 10 != 0 || !(-100000..=100000).contains(n))
                || path
                    .windows(2)
                    .any(|p| (p[0][0] == p[1][0]) == (p[0][1] == p[1][1]))
            {
                return Err(INVALID);
            }
        }
        if self.vectors.iter().any(|v| v.expected.is_empty()) {
            return Err("建议中的每组核对都需要给出预期输出。");
        }
        Ok(())
    }
}

// IDs can shift when Logisim splits a wire at a new junction. Compare
// actual segments as an undirected multiset instead of comparing wN.
fn wire_delta(before: &Circuit, after: &Circuit, delta: &mut Delta) -> Result<()> {
    let mut counts = BTreeMap::new();
    for (circuit, sign) in [(before, -1i32), (after, 1)] {
        for wire in &circuit.wires {
            let from = (wire.from.x, wire.from.y);
            let to = (wire.to.x, wire.to.y);
            *counts.entry((from.min(to), from.max(to))).or_insert(0) += sign;
        }
    }
    for (((x, y), (u, v)), count) in counts {
        if delta.added.len() + delta.removed.len() + count.unsigned_abs() as usize > 256 {
            return Err(LIMIT);
        }
        let items = if count > 0 {
            &mut delta.added
        } else {
            &mut delta.removed
        };
        for _ in 0..count.unsigned_abs() {
            items.push(Segment {
                from: Point { x, y },
                to: Point { x: u, y: v },
            });
        }
    }
    if delta.added.is_empty() && delta.removed.is_empty() && delta.attributes.is_empty() {
        return Err(NO_CHANGE);
    }
    Ok(())
}

impl Context {
    pub(super) async fn prepare(
        &self,
        host: &Host,
        mut request: Propose,
    ) -> Result<(Proposal, vibe_circuit_document::Document)> {
        let (name, before) = self.definition(None, &request.snapshot)?;
        request.validate(&before)?;
        let original = match &request.sequence {
            Some(plan) => Some(plan.bind_for_review(host, &self.doc, &before).await?),
            None => None,
        };
        let revision = self.doc.snapshot();
        if let Some(connection) = request.replace_input.take() {
            let mut native = host.native.lock().await;
            if native.refresh_snapshot(&revision).map_err(|_| CHANGED)?
                != self.dependencies.libraries
            {
                return Err(CHANGED);
            }
            let plan = rewire::plan(
                &mut native,
                &self.doc,
                name,
                &rewire::Request {
                    source: connection.source.into(),
                    target: connection.target.into(),
                    tap: None,
                    via: vec![],
                },
            )
            .await
            .map_err(|_| "无法安全地改接这条支线。请核对端口、位宽、分叉及驱动方向。")?;
            let Edit::Batch { edits } = plan else {
                return Err(INVALID);
            };
            for edit in edits {
                match edit {
                    Edit::Delete { ids } => request.remove_wires.extend(ids),
                    Edit::Wire { points } => request
                        .wires
                        .push(points.into_iter().map(|p| [p.x, p.y]).collect()),
                    _ => return Err(INVALID),
                }
            }
            // Keep the same review surface and size limits as explicit wire edits.
            request.validate(&before)?;
        }
        let mut edits = Vec::new();
        let mut delta = Delta::default();
        if !request.remove_wires.is_empty() {
            edits.push(Edit::Delete {
                ids: request.remove_wires,
            });
        }
        if !request.attributes.is_empty() {
            let mut native = host.native.lock().await;
            if native.refresh_snapshot(&revision).map_err(|_| CHANGED)?
                != self.dependencies.libraries
            {
                return Err(CHANGED);
            }
            let libraries = revision.libraries();
            for update in request.attributes {
                let c = before
                    .components
                    .iter()
                    .find(|c| c.id == update.component)
                    .ok_or(INVALID)?;
                if !libraries.iter().any(|(id, desc)| {
                    c.library.as_ref() == Some(id)
                        && match desc.as_str() {
                            "#Wiring" | "#Gates" | "#Base" => {
                                !update.values.contains_key("trigger")
                            }
                            "#Memory" => {
                                c.name == "Register"
                                    && update.values.keys().all(|key| key == "trigger")
                            }
                            _ => false,
                        }
                }) {
                    return Err(UNSUPPORTED);
                }
                let reply = native
                    .properties(&revision, name, &c.id, update.values.clone(), false)
                    .await
                    .map_err(|_| UNSUPPORTED)?;
                let resolved =
                    component_attributes(serialized_component(&reply).map_err(|_| UNSUPPORTED)?)
                        .ok_or(UNSUPPORTED)?;
                let mut values = BTreeMap::new();
                for key in update.values.keys() {
                    let value = resolved.get(key).ok_or(UNSUPPORTED)?;
                    let old = c.attributes.get(key);
                    if old != Some(value) {
                        if !safe_text(value, 100) || old.is_some_and(|v| !safe_text(v, 256)) {
                            return Err(UNSUPPORTED);
                        }
                        delta.attributes.push(Property {
                            component: c.id.clone(),
                            part: c.name.clone(),
                            at: c.location,
                            name: key.clone(),
                            from: old.cloned(),
                            to: value.clone(),
                        });
                        values.insert(key.clone(), value.clone());
                    }
                }
                if !values.is_empty() {
                    edits.push(Edit::Attributes {
                        id: c.id.clone(),
                        values,
                    });
                }
            }
        }
        for path in request.wires {
            edits.push(Edit::Wire {
                points: path.into_iter().map(|[x, y]| Point { x, y }).collect(),
            });
        }
        if edits.is_empty() {
            return Err(NO_CHANGE);
        }
        let (candidate, edit) = self
            .doc
            .prepare_edit(&self.view.revision, name, Edit::Batch { edits }, TITLE)
            .map_err(|_| INVALID)?;
        let after = candidate
            .circuit_view(name)
            .map_err(|_| INVALID)?
            .ok_or(INVALID)?;
        wire_delta(&before, &after, &mut delta)?;
        // Reassigning a watched name to a second pin could turn an unchanged
        // circuit into an apparent fix. A physical watch survives a rename.
        if let Some(bindings) = &original
            && delta
                .attributes
                .iter()
                .any(|a| a.name == "label" && bindings.watches_label_of(&a.component))
        {
            return Err("建议会重命名正在核对的输出引脚。请改用原引脚的 component 和 port 核对。");
        }
        let proposed = match &request.sequence {
            Some(plan) => Some(plan.bind_for_review(host, &candidate, &after).await?),
            None => None,
        };
        let targets = original.as_ref().zip(proposed.as_ref());
        let (pictures, ports) = picture::render(host, self, &candidate, &delta, targets).await?;
        let checks = if request.vectors.is_empty() {
            None
        } else {
            let before =
                vectors::compare(host, &self.doc, &before, request.vectors.clone()).await?;
            let mut after = vectors::compare(host, &candidate, &after, request.vectors).await?;
            if before["omitted"] != 0 || after["omitted"] != 0 {
                return Err("无法展示全部输入和核对结果，请减少向量数量。");
            }
            vectors::mark_regressions(&before, &mut after)?;
            Some(json!({"before":before,"after":after}))
        };
        let timing = match targets {
            Some((a, b)) => Some(timing::compare(host, a, b, ports).await?),
            None => None,
        };
        let review = Review {
            id: Uuid::new_v4(),
            circuit: name.into(),
            reason: request.reason,
            auto_save: self.auto_save,
            had_unsaved_changes: self.doc.dirty(),
            delta,
            pictures,
            checks,
            timing,
        };
        Ok((
            Proposal {
                edit,
                saved: self.doc.saved_revision().map(str::to_owned),
                review: Arc::new(review),
            },
            candidate,
        ))
    }
}
