//! Only the process running a turn receives its unfinished text. Keep one
//! in-flight reply for a panel reopened mid-answer. History owns finished items.
use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Channel;

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Update {
    Start { id: String, text: String },
    Append { id: String, delta: String },
    Complete { id: String, text: String },
    Clear,
}

#[derive(Default)]
pub(super) struct Reply {
    current: Option<(String, String)>,
    panel: Option<Channel<Update>>,
}

impl Reply {
    pub(super) fn follow(&mut self, panel: Channel<Update>) {
        self.panel = Some(panel);
        if let Some((id, text)) = &self.current {
            self.send(Update::Start {
                id: id.clone(),
                text: text.clone(),
            });
        }
    }

    fn send(&mut self, event: Update) {
        if let Some(panel) = &self.panel
            && panel.send(event).is_err()
        {
            self.panel = None;
        }
    }

    pub(super) fn clear(&mut self) {
        self.current = None;
        self.send(Update::Clear);
    }

    pub(super) fn observe(&mut self, method: &str, params: &Value) {
        let item = &params["item"];
        match method {
            "item/started" | "item/completed" if item["type"] == "agentMessage" => {
                let (Some(id), Some(text)) = (item["id"].as_str(), item["text"].as_str()) else {
                    return;
                };
                let id = id.to_owned();
                let text = text.to_owned();
                if method == "item/started" {
                    self.current = Some((id.clone(), text.clone()));
                    self.send(Update::Start { id, text });
                } else if self.current.as_ref().is_some_and(|(key, _)| *key == id) {
                    self.current = None;
                    self.send(Update::Complete { id, text });
                }
            }
            "item/agentMessage/delta" => {
                let Some((id, text)) = &mut self.current else {
                    return;
                };
                let Some(delta) = params["delta"].as_str() else {
                    return;
                };
                if params["itemId"] != *id {
                    return;
                }
                // Bound a partial reply just like a full frame. On overflow
                // leave this item to the ordinary transcript reader.
                if text.len() + delta.len() > super::server::MAX_FRAME as usize {
                    self.clear();
                    return;
                }
                text.push_str(delta);
                let id = id.clone();
                self.send(Update::Append {
                    id,
                    delta: delta.to_owned(),
                });
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    #[test]
    fn a_new_panel_gets_the_current_reply_and_only_public_text() {
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let channel = |name: &'static str| {
            let events = events.clone();
            Channel::new(move |data| {
                let update = data.deserialize::<Value>().unwrap();
                events.lock().unwrap().push(json!([name, update]));
                Ok(())
            })
        };
        let mut reply = Reply::default();
        reply.follow(channel("first"));
        reply.observe(
            "item/started",
            &json!({"item":{"id":"r","type":"reasoning","text":"hidden"}}),
        );
        reply.observe(
            "item/agentMessage/delta",
            &json!({"itemId":"r","delta":"hidden"}),
        );
        reply.observe(
            "item/started",
            &json!({"item":{"id":"a","type":"agentMessage","text":""}}),
        );
        reply.observe(
            "item/agentMessage/delta",
            &json!({"itemId":"other","delta":"hidden"}),
        );
        reply.observe(
            "item/agentMessage/delta",
            &json!({"itemId":"a","delta":"输入"}),
        );
        reply.follow(channel("next"));
        reply.observe(
            "item/agentMessage/delta",
            &json!({"itemId":"a","delta":"为零"}),
        );
        reply.observe(
            "item/completed",
            &json!({"item":{"id":"a","type":"agentMessage","text":"输入为零。"}}),
        );
        reply.observe(
            "item/agentMessage/delta",
            &json!({"itemId":"a","delta":"late"}),
        );
        reply.follow(channel("last"));
        reply.clear();
        assert_eq!(
            *events.lock().unwrap(),
            vec![
                json!(["first",{"type":"start","id":"a","text":""}]),
                json!(["first",{"type":"append","id":"a","delta":"输入"}]),
                json!(["next",{"type":"start","id":"a","text":"输入"}]),
                json!(["next",{"type":"append","id":"a","delta":"为零"}]),
                json!(["next",{"type":"complete","id":"a","text":"输入为零。"}]),
                json!(["last",{"type":"clear"}]),
            ]
        );
    }
}
