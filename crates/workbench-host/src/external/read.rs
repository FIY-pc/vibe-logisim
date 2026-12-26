use super::{Context, Result, STALE};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use vibe_logisim_runtime::simulation::SimulationRegistry;

#[derive(Clone, Default, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Inspect {
    /// Private candidate ID from propose_edits(previewOnly=true). Omit for the original.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::candidate_id"
    )]
    pub(super) candidate: Option<String>,
    /// Circuit in the shared file. Defaults to the page visible in the window.
    pub circuit: Option<String>,
    /// Snapshot returned by inspect_circuit. Required for subsequent pages and IDs.
    pub snapshot: Option<String>,
    /// Only these component or wire IDs, in document order.
    pub ids: Option<Vec<String>>,
    /// Offset in the combined list of components followed by wires.
    pub offset: Option<usize>,
    /// Maximum items to include (default 40, maximum 100).
    pub limit: Option<usize>,
}

#[derive(Clone, Default, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Signals {
    /// Snapshot returned by inspect_circuit.
    pub snapshot: String,
    /// Limit the result to these component IDs in the visible instance.
    pub ids: Option<Vec<String>>,
    pub offset: Option<usize>,
    /// Maximum components to include (default 40, maximum 100).
    pub limit: Option<usize>,
}

const INVALID: &str = "请指定有效的电路、对象或分页范围。";
const LIMIT: usize = 100;

pub(super) fn page(
    offset: Option<usize>,
    limit: Option<usize>,
    ids: &Option<Vec<String>>,
) -> Result<(usize, usize)> {
    let limit = limit.unwrap_or(40);
    if !(1..=LIMIT).contains(&limit) || ids.as_ref().is_some_and(|v| v.len() > LIMIT) {
        return Err(INVALID);
    }
    Ok((offset.unwrap_or(0), limit))
}

fn include(ids: &Option<Vec<String>>, id: &str) -> bool {
    ids.as_ref().is_none_or(|ids| ids.iter().any(|i| i == id))
}

// Plugin property names can overlap built-in ones. Never pass through
// arbitrary values, source paths, descriptors or memory contents.
fn shared_attribute(origin: &str, part: &str, key: &str, value: &str) -> bool {
    match key {
        "label" => true,
        "facing" => matches!(value, "east" | "south" | "west" | "north"),
        _ if origin != "builtIn" || value.len() > 32 => false,
        "width" | "inputs" | "select" | "data" | "fanout" => value.parse::<u32>().is_ok(),
        "output" | "threeState" | "negate0" | "negate1" => matches!(value, "true" | "false"),
        "trigger" => matches!(value, "rising" | "falling" | "high" | "low"),
        "value" if part == "Constant" => value.strip_prefix("0x").map_or_else(
            || value.parse::<i64>().is_ok(),
            |hex| u32::from_str_radix(hex, 16).is_ok(),
        ),
        _ => false,
    }
}

impl Context {
    pub(super) fn inspect(&self, query: Inspect) -> Result<Value> {
        let (offset, limit) = page(query.offset, query.limit, &query.ids)?;
        let name = query.circuit.as_ref().unwrap_or(&self.view.circuit);
        let snapshot = self.token(name);
        if (offset != 0 || query.ids.is_some() || query.snapshot.is_some())
            && query.snapshot.as_ref() != Some(&snapshot)
        {
            return Err(STALE);
        }
        let summary = self.doc.summary();
        let circuit = self
            .doc
            .circuit_view(name)
            .map_err(|_| INVALID)?
            .ok_or(INVALID)?;
        let libraries = self.doc.snapshot().libraries();
        let selected = &self.view.selection;
        let mut items = Vec::new();
        let mut total = 0;
        let mut add = |id: &str, item: &dyn Fn() -> Value| {
            if include(&query.ids, id) {
                if total >= offset && items.len() < limit {
                    items.push(item());
                }
                total += 1;
            }
        };
        for c in &circuit.components {
            add(&c.id, &|| {
                let origin = match &c.library {
                    None if summary.circuits.contains(&c.name) => "local",
                    Some(id) => match libraries.iter().find(|(key, _)| key == id) {
                        Some((_, desc)) if desc.starts_with('#') => "builtIn",
                        Some(_) => "library",
                        None => "unknown",
                    },
                    None => "unknown",
                };
                let mut attrs: serde_json::Map<_, _> = c
                    .attributes
                    .iter()
                    .filter(|(key, value)| shared_attribute(origin, &c.name, key, value))
                    .map(|(k, v)| (k.clone(), json!(v.chars().take(256).collect::<String>())))
                    .collect();
                // Only the button's user-facing name and binding are shared.
                if origin == "builtIn"
                    && c.name == "Button"
                    && let Some(raw) = c.attributes.get("buttonDefinition")
                    && let Ok(def) = serde_json::from_str::<Value>(raw)
                {
                    let mut binding = json!({});
                    for key in ["label", "key"] {
                        if let Some(text) = def[key].as_str().filter(|s| s.len() <= 256) {
                            binding[key] = json!(text);
                        }
                    }
                    attrs.insert("buttonDefinition".into(), json!(binding.to_string()));
                }
                json!({"kind":"component","id":c.id,"part":c.name,"location":c.location,
                    "origin":origin,"subcircuit":origin=="local", "attributes":attrs})
            });
        }
        for w in &circuit.wires {
            add(
                &w.id,
                &|| json!({"kind":"wire","id":w.id,"from":w.from,"to":w.to}),
            );
        }
        Ok(json!({
            "scope":self.lab.scope, "document":self.document_id,
            "portSnapshot":self.port_token(name),
            "dependencies":self.dependencies.libraries.fingerprint(),
            "snapshot":snapshot, "revision":self.doc.revision(),"dirty":self.doc.dirty(),
            "main":summary.main, "circuits":summary.circuits,
            "proposals": self.proposals,
            "view":{"circuit":self.view.circuit,"instance":self.view.instance,
                "selection":selected.iter().take(LIMIT).collect::<Vec<_>>(),"selectionCount":selected.len()},
            "circuit":name,"components":circuit.components.len(),"wires":circuit.wires.len(),
            "offset":offset,"total":total,"next":(offset.saturating_add(items.len())<total).then(|| offset+items.len()),
            "items":items
        }))
    }

    pub(super) fn signals(
        &self,
        sim: &SimulationRegistry,
        query: Signals,
        complete: bool,
    ) -> Result<Value> {
        if query.snapshot != self.token(&self.view.circuit) {
            return Err(STALE);
        }
        // A running clock can advance between page requests. Take one bounded
        // copy under the existing frame lock or return no components at all.
        const MAX_SAMPLE: usize = 2048;
        let (offset, limit) = if complete {
            if query.offset.unwrap_or(0) != 0
                || query.ids.as_ref().is_some_and(|ids| ids.len() > MAX_SAMPLE)
            {
                return Err(INVALID);
            }
            (0, MAX_SAMPLE)
        } else {
            page(query.offset, query.limit, &query.ids)?
        };
        let unavailable = || json!({"snapshot":query.snapshot,"available":false});
        let Some((run, frame, total)) = sim.signal_page(
            &self.doc,
            &self.dependencies.libraries,
            query.ids.as_deref(),
            offset,
            limit,
        ) else {
            return Ok(unavailable());
        };
        // External views have no separate root selector for nested instances.
        if (frame.root_circuit.is_some() && !frame.instance_path.is_empty())
            || frame.instance_path != self.view.instance
            || frame.circuit != self.view.circuit
        {
            return Ok(unavailable());
        }
        if complete && total > limit {
            return Err("现场元件过多，请按 ID 选择最多 2048 个元件。");
        }
        let clock = frame.clock;
        Ok(json!({
            "snapshot":query.snapshot, "available":true, "root":frame.root_circuit.unwrap_or(run.root_circuit),"startedAt":run.started_at,
            "circuit":frame.circuit,"instance":frame.instance_path,"at":frame.at,
            "commandSequence":frame.command_sequence,
            "clock":{"ticks":clock.ticks,"running":clock.running,"frequency":clock.frequency,
                "automatic":clock.automatic,"pending":clock.pending,"oscillating":clock.oscillating,
                "failed":clock.failure.is_some()},
            "components":frame.components, "total":total,"offset":offset,
            "next":(offset.saturating_add(frame.components.len())<total).then(|| offset + frame.components.len())
        }))
    }
}
