use super::{Context, Result};
use crate::Host;
use crate::documents::checks::timing::check;
pub(super) use crate::documents::checks::timing::{Sequence, compare};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Timing {
    /// Snapshot for this circuit from inspect_circuit.
    snapshot: String,
    /// Defaults to the definition visible in the window.
    circuit: Option<String>,
    sequence: Sequence,
}

impl Context {
    pub(super) async fn timing(&self, host: &Host, query: Timing) -> Result<Value> {
        let (name, circuit) = self.definition(query.circuit.as_deref(), &query.snapshot)?;
        let (mut report, samples) = check(host, &self.doc, &circuit, &query.sequence).await?;
        report["snapshot"] = json!(query.snapshot);
        report["circuit"] = json!(name);
        report["samples"] = json!(samples);
        Ok(report)
    }
}
