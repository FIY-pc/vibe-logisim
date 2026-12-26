use super::{Context, Result};
use crate::Host;
pub use crate::documents::checks::vectors::Vector;
use crate::documents::checks::vectors::check;
pub(super) use crate::documents::checks::vectors::{compare, mark_regressions};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Vectors {
    /// Snapshot for this circuit from inspect_circuit.
    pub snapshot: String,
    /// Defaults to the page visible in the desktop.
    pub circuit: Option<String>,
    /// 1–64 independent pin assignments. No clock steps or retained state.
    pub vectors: Vec<Vector>,
}

impl Context {
    pub(super) async fn vectors(&self, host: &Host, query: Vectors) -> Result<Value> {
        let (name, circuit) = self.definition(query.circuit.as_deref(), &query.snapshot)?;
        let mut report = check(host, &self.doc, &circuit, query.vectors, false).await?;
        report["snapshot"] = json!(query.snapshot);
        report["circuit"] = json!(name);
        Ok(report)
    }
}
