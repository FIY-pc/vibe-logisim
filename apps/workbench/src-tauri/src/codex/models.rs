//! Discover choices without creating a conversation or taking over an existing one.
use super::server::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};

const UNAVAILABLE: &str = "无法读取模型和思考深度。请检查 Codex CLI 和当前工作目录的配置。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub(super) models: Vec<Model>,
    pub(super) default_model: Option<String>,
    pub(super) default_effort: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Model {
    pub(super) id: String,
    pub(super) label: String,
    pub(super) efforts: Vec<String>,
    pub(super) default_effort: Option<String>,
}

// Discard all other settings before fetching the catalog. The effective
// project settings can differ from the app-server's private working directory.
#[derive(Deserialize)]
struct Settings {
    model: Option<String>,
    model_provider: Option<String>,
    model_reasoning_effort: Option<String>,
}

fn text(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.trim().is_empty())
}

impl Model {
    fn read(row: &Value) -> Result<Self, &'static str> {
        // Send the model field to Codex, even if the picker id differs.
        let id = text(&row["model"]).ok_or(UNAVAILABLE)?;
        let mut efforts = Vec::new();
        for option in row["supportedReasoningEfforts"]
            .as_array()
            .ok_or(UNAVAILABLE)?
        {
            if let Some(effort) = text(&option["reasoningEffort"])
                && !efforts.iter().any(|e| e == effort)
            {
                efforts.push(effort.to_owned());
            }
        }
        let default_effort = text(&row["defaultReasoningEffort"])
            .filter(|effort| efforts.iter().any(|e| e == effort))
            .map(str::to_owned);
        Ok(Self {
            id: id.to_owned(),
            label: text(&row["displayName"]).unwrap_or(id).to_owned(),
            efforts,
            default_effort,
        })
    }
}

#[derive(Default)]
struct Pages {
    models: Vec<Model>,
    defaults: HashSet<String>,
    cursors: HashSet<String>,
}

impl Pages {
    fn append(&mut self, page: Value) -> Result<Option<String>, &'static str> {
        for row in page["data"].as_array().ok_or(UNAVAILABLE)? {
            if row["hidden"].as_bool().ok_or(UNAVAILABLE)? {
                continue;
            }
            let model = Model::read(row)?;
            if row["isDefault"] == true {
                self.defaults.insert(model.id.clone());
            }
            if !self.models.iter().any(|m| m.id == model.id) {
                self.models.push(model);
            }
        }
        match &page["nextCursor"] {
            Value::Null => Ok(None),
            Value::String(cursor) if self.cursors.insert(cursor.clone()) => {
                Ok(Some(cursor.clone()))
            }
            _ => Err(UNAVAILABLE),
        }
    }

    fn finish(self, settings: Settings) -> Catalog {
        // A configured model can be private or unlisted. Keep its identity
        // without advertising it as a choice or borrowing another model's effort.
        let default_model = settings.model.filter(|m| !m.trim().is_empty()).or_else(|| {
            if self.defaults.len() == 1 {
                self.defaults.into_iter().next()
            } else {
                None
            }
        });
        let selected = self
            .models
            .iter()
            .find(|m| Some(&m.id) == default_model.as_ref());
        let default_effort = match settings
            .model_reasoning_effort
            .filter(|e| !e.trim().is_empty())
        {
            Some(e) => selected.is_none_or(|m| m.efforts.contains(&e)).then_some(e),
            None => selected.and_then(|m| m.default_effort.clone()),
        };
        Catalog {
            models: self.models,
            default_model,
            default_effort,
        }
    }
}

pub(super) async fn list(client: &mut Client, cwd: Option<&Path>) -> Result<Catalog, &'static str> {
    let cwd = cwd
        .map(|path| path.to_str().ok_or(UNAVAILABLE))
        .transpose()?;
    let settings: Settings = serde_json::from_value(
        client
            .request("config/read", json!({"cwd":cwd, "includeLayers":false}))
            .await
            .map_err(|_| UNAVAILABLE)?
            .get_mut("config")
            .ok_or(UNAVAILABLE)?
            .take(),
    )
    .map_err(|_| UNAVAILABLE)?;
    let mut pages = Pages::default();
    let mut cursor = None;
    loop {
        let page = client
            .request(
                "model/list",
                json!({
                    "modelProvider": settings.model_provider, "includeHidden": false,
                    "limit": 100, "cursor": cursor
                }),
            )
            .await
            .map_err(|_| UNAVAILABLE)?;
        cursor = pages.append(page)?;
        if cursor.is_none() {
            return Ok(pages.finish(settings));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(model: &str, is_default: bool) -> Value {
        json!({
            "id": "picker-entry", "model": model, "displayName": "Example",
            "hidden": false, "isDefault": is_default, "defaultReasoningEffort": "low",
            "supportedReasoningEfforts": [
                {"reasoningEffort":"low"}, {"reasoningEffort":"extra"},
                {"reasoningEffort":"extra"}, {"reasoningEffort":""}
            ]
        })
    }

    fn settings(config: Value) -> Settings {
        serde_json::from_value(config).unwrap()
    }

    #[test]
    fn project_defaults_do_not_replace_model_defaults_or_expand_choices() {
        let mut pages = Pages::default();
        let mut hidden = row("private", false);
        hidden["hidden"] = json!(true);
        let next = pages
            .append(json!({
                "data":[hidden, row("first", true)], "nextCursor":"more"
            }))
            .unwrap();
        assert_eq!(next.as_deref(), Some("more"));
        let last = pages
            .append(json!({
                "data":[row("first", true), row("other", false)], "nextCursor":null
            }))
            .unwrap();
        assert!(last.is_none());
        let catalog = pages.finish(settings(json!({
            "model":"other", "model_reasoning_effort":"extra", "model_provider":"local",
            "instructions":"private"
        })));
        assert_eq!(
            serde_json::to_value(catalog).unwrap(),
            json!({
                "models":[
                    {"id":"first","label":"Example","efforts":["low","extra"],"defaultEffort":"low"},
                    {"id":"other","label":"Example","efforts":["low","extra"],"defaultEffort":"low"}
                ],
                "defaultModel":"other","defaultEffort":"extra"
            })
        );
    }

    #[test]
    fn only_a_known_default_can_supply_a_missing_effort() {
        let catalog = |config| {
            let mut pages = Pages::default();
            pages
                .append(json!({"data":[row("first", false),row("second", true)]}))
                .unwrap();
            pages.finish(settings(config))
        };
        let defaults = catalog(json!({"model":null, "model_reasoning_effort":null}));
        assert_eq!(defaults.default_model.as_deref(), Some("second"));
        assert_eq!(defaults.default_effort.as_deref(), Some("low"));
        let custom = catalog(json!({"model":"custom"}));
        assert_eq!(custom.default_model.as_deref(), Some("custom"));
        assert!(custom.default_effort.is_none());
        assert_eq!(custom.models.len(), 2);
        let explicit = catalog(json!({"model":"custom","model_reasoning_effort":"special"}));
        assert_eq!(explicit.default_effort.as_deref(), Some("special"));
        assert!(
            catalog(json!({"model_reasoning_effort":"unsupported"}))
                .default_effort
                .is_none()
        );
    }

    #[test]
    fn unknown_defaults_and_empty_choices_are_not_guessed() {
        let mut pages = Pages::default();
        let mut entry = row("plain", false);
        entry["displayName"] = json!(" ");
        entry["supportedReasoningEfforts"] = json!([]);
        pages.append(json!({"data":[entry]})).unwrap();
        let catalog = pages.finish(settings(json!({})));
        assert!(catalog.default_model.is_none());
        assert!(catalog.default_effort.is_none());
        assert_eq!(catalog.models[0].label, "plain");
        assert!(catalog.models[0].default_effort.is_none());
        let mut ambiguous = Pages::default();
        ambiguous
            .append(json!({"data":[row("one",true),row("two",true)]}))
            .unwrap();
        assert!(
            ambiguous
                .finish(settings(json!({})))
                .default_model
                .is_none()
        );
    }

    #[test]
    fn incomplete_or_cyclic_pages_cannot_return_a_partial_catalog() {
        let mut pages = Pages::default();
        assert!(
            pages
                .append(json!({"data":[{"id":"picker-entry", "hidden":false}]}))
                .is_err()
        );
        let mut malformed = row("private", false);
        malformed["hidden"] = json!("true");
        assert!(pages.append(json!({"data":[malformed]})).is_err());
        for cursor in ["one", "two"] {
            pages
                .append(json!({"data":[], "nextCursor":cursor}))
                .unwrap();
        }
        assert!(
            pages
                .append(json!({"data":[], "nextCursor":"one"}))
                .is_err()
        );
        assert!(pages.append(json!({"data":[], "nextCursor":42})).is_err());
    }
}
