//! The catalog is advisory. Recheck a deliberate change on the service
//! that will own the next request. A passive read never wakes a conversation.
use super::{models, queue::QueuedMessage, server::Client, writer::WriterPool};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use uuid::Uuid;

const UNAVAILABLE: &str = "这项选择已不可用，消息未发送。请重新选择模型和思考深度。";
const UNCONFIRMED: &str = "未能确认模型和思考深度，消息未发送。请在 Codex 中查看。";
const CHANGED: &str = "对话的设置已变化，消息未发送。请重新选择或沿用原对话设置。";
const BUSY: &str = "还有待发消息或正在处理的任务，请稍后切换模型或思考深度。";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Choice {
    model: String,
    effort: Option<String>,
}

#[derive(Deserialize)]
pub struct Change {
    previous: Option<Choice>,
    next: Choice,
}

impl Choice {
    pub(super) fn read(thread: &Value) -> Option<Self> {
        Some(Self {
            model: thread["model"].as_str()?.to_owned(),
            effort: thread["reasoningEffort"].as_str().map(str::to_owned),
        })
    }

    fn supported(&self, catalog: &models::Catalog) -> bool {
        catalog.models.iter().any(|m| {
            m.id == self.model
                && match &self.effort {
                    Some(e) => m.efforts.contains(e),
                    None => m.efforts.is_empty(),
                }
        })
    }

    pub(super) async fn validate(
        &self,
        client: &mut Client,
        cwd: &Path,
    ) -> Result<(), &'static str> {
        self.supported(&models::list(client, Some(cwd)).await?)
            .then_some(())
            .ok_or(UNAVAILABLE)
    }

    pub(super) fn params(&self, id: Uuid) -> Value {
        json!({"threadId":id,"model":self.model,"effort":self.effort})
    }
}

async fn current(client: &mut Client, id: Uuid) -> Result<Choice, &'static str> {
    let meta = client
        .request("thread/read", json!({"threadId":id,"includeTurns":false}))
        .await
        .map_err(|_| UNCONFIRMED)?;
    let thread = &meta["thread"];
    if thread["id"] != id.to_string() {
        return Err(UNCONFIRMED);
    }
    Choice::read(thread).ok_or(UNCONFIRMED)
}

pub(super) async fn apply(
    client: &mut Client,
    id: Uuid,
    settings: Value,
) -> Result<(), &'static str> {
    client
        .request("thread/settings/update", settings.clone())
        .await
        .map_err(|_| UNCONFIRMED)?;
    let actual = current(client, id).await?;
    if actual.model != settings["model"]
        || settings["effort"]
            .as_str()
            .is_some_and(|effort| actual.effort.as_deref() != Some(effort))
    {
        return Err(UNCONFIRMED);
    }
    Ok(())
}

async fn ensure_idle(client: &mut Client, id: Uuid) -> Result<(), &'static str> {
    if client.queue_head(id).await?.is_none() && !client.started(id) {
        Ok(())
    } else {
        Err(BUSY)
    }
}

impl Change {
    fn needs_update(&self, actual: &Choice) -> Result<bool, &'static str> {
        if self.next == *actual {
            Ok(false)
        } else if self.previous.as_ref() == Some(actual) {
            Ok(true)
        } else {
            Err(CHANGED)
        }
    }

    // Only called as part of an explicit send in the creating workspace.
    // Resume can drain pending input, so never use it to populate a menu.
    pub(super) async fn submit(
        &self,
        program: &Path,
        id: Uuid,
        cwd: &Path,
        text: &str,
        images: &[String],
        writers: &WriterPool,
    ) -> Result<QueuedMessage, &'static str> {
        let mut client = Client::open(program).await?;
        self.next.validate(&mut client, cwd).await?;
        ensure_idle(&mut client, id).await?;
        client.defer_writer_events();
        let resumed = client
            .request("thread/resume", json!({"threadId":id,"excludeTurns":true}))
            .await
            .map_err(|_| "暂时无法更改设置，消息未发送。请在 Codex 中调整，或沿用原对话设置。")?;
        if !super::writer::same_workspace(&resumed["thread"], id, cwd) {
            return Err(UNCONFIRMED);
        }
        let entry = async {
            // A competing submission between queue/list and resume can
            // already be dequeued even though thread/read still says idle.
            let actual = current(&mut client, id).await?;
            ensure_idle(&mut client, id).await?;
            if self.needs_update(&actual)? {
                apply(&mut client, id, self.next.params(id)).await?;
                ensure_idle(&mut client, id).await?;
            }
            // Adding through the separate reader can leave the writer
            // waiting for its next external queue poll.
            client.queue_add(id, text, images).await
        }
        .await;
        // Even if we declined to send, don't kill a turn which resume
        // already started in this verified workspace.
        if entry.is_ok() || client.started(id) {
            let receipt = entry
                .as_ref()
                .ok()
                .map(|e| (e.id.clone(), e.client_id.clone()));
            writers.start(
                client.program.clone(),
                id,
                cwd.to_owned(),
                receipt,
                Some((client, super::MessageIds::for_thread(&resumed["thread"]))),
            );
        } else {
            client.close().await;
        }
        entry
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn selection(model: &str, effort: &str) -> Choice {
        Choice {
            model: model.to_owned(),
            effort: Some(effort.to_owned()),
        }
    }

    #[test]
    fn advertised_efforts_belong_to_their_model() {
        let catalog = models::Catalog {
            default_model: Some("unlisted".into()),
            default_effort: Some("high".into()),
            models: vec![models::Model {
                id: "A".into(),
                label: "Friendly name".into(),
                efforts: vec!["low".into()],
                default_effort: Some("low".into()),
            }],
        };
        assert!(selection("A", "low").supported(&catalog));
        assert!(!selection("A", "high").supported(&catalog));
        assert!(!selection("Friendly name", "low").supported(&catalog));
        assert!(!selection("unlisted", "high").supported(&catalog));
        let missing_depth = Choice::read(&json!({"model":"A"})).unwrap();
        assert!(!missing_depth.supported(&catalog));
    }

    #[test]
    fn only_replace_the_choice_seen_by_the_user() {
        let original = selection("A", "low");
        let mut change = Change {
            previous: Some(original.clone()),
            next: selection("A", "high"),
        };
        assert_eq!(change.needs_update(&original), Ok(true));
        assert_eq!(change.needs_update(&change.next), Ok(false));
        assert_eq!(change.needs_update(&selection("A", "medium")), Err(CHANGED));
        assert_eq!(change.needs_update(&selection("B", "low")), Err(CHANGED));
        change.previous = None;
        assert_eq!(change.needs_update(&original), Err(CHANGED));
        assert_eq!(change.needs_update(&change.next), Ok(false));
    }
}
