//! Offer a location to the user. Navigation and selection belong to the window.
use super::{Context, Host, Result, STALE};
use crate::documents::checks::Cases;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vibe_circuit_document::Point;

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PointTo {
    /// Design scope from inspect_circuit.
    scope: String,
    root: String,
    /// IDs of local placements from root down to the component's definition.
    #[serde(default)]
    path: Vec<String>,
    component: String,
    port: Option<usize>,
    /// Short plain text from this client, not a verified workbench result.
    message: Option<String>,
    /// Optional input vectors or one timing sequence for this definition.
    /// Each row or watch must include expectations. The user chooses whether to run them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cases: Option<Cases>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub id: Uuid,
    pub document_id: String,
    pub revision: String,
    pub root: String,
    pub path: Vec<String>,
    pub circuit: String,
    pub component: String,
    pub port: Option<usize>,
    pub point: Option<Point>,
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cases: Option<Cases>,
}

const INVALID: &str = "请核对电路、实例路径和元件。";

impl Context {
    pub(super) async fn locate(&self, host: &Host, query: PointTo) -> Result<Location> {
        if query.scope != self.lab.scope.to_string() {
            return Err(STALE);
        }
        if query.path.len() > 64 {
            return Err(INVALID);
        }
        let message = query
            .message
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(text) = message
            && (text.chars().count() > 240
                || text.chars().any(|c| {
                    c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                }))
        {
            return Err("定位说明最多 240 字，请使用单行纯文本。");
        }
        let sheet = |name: &str| {
            self.doc
                .circuit_view(name)
                .map_err(|_| INVALID)?
                .ok_or(INVALID)
        };
        let mut name = query.root.clone();
        let mut page = sheet(&name)?;
        let mut visited = std::collections::HashSet::from([name.clone()]);
        for id in &query.path {
            let child = page
                .components
                .iter()
                .find(|c| c.id == *id && c.library.is_none())
                .ok_or(INVALID)?;
            name = child.name.clone();
            if !visited.insert(name.clone()) {
                return Err(INVALID);
            }
            page = sheet(&name)?;
        }
        if !page.components.iter().any(|c| c.id == query.component) {
            return Err(INVALID);
        }
        if let Some(cases) = &query.cases {
            cases.validate_offer(host, &self.doc, &page).await?;
        }
        let point = match query.port {
            Some(index) => Some(self.terminal(host, &name, &query.component, index).await?),
            None => None,
        };
        Ok(Location {
            id: Uuid::new_v4(),
            document_id: self.doc.id.clone(),
            revision: self.doc.revision(),
            root: query.root,
            path: query.path,
            circuit: name,
            component: query.component,
            port: query.port,
            point,
            message: message.map(str::to_owned),
            cases: query.cases,
        })
    }
}
