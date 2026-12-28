//! The reader can lag behind the writer by several messages. Replay the
//! public text of the current turn when a panel attaches mid-answer.
use serde::Serialize;
use serde_json::Value;
use std::collections::VecDeque;
use tauri::ipc::Channel;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Paragraph {
    turn_id: String,
    id: String,
    text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    commentary: bool,
}

impl Paragraph {
    fn bytes(&self) -> usize {
        self.turn_id.len() + self.id.len() + self.text.len()
    }
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Update {
    Replay {
        completed: VecDeque<Paragraph>,
        current: Option<Paragraph>,
    },
    Start(Paragraph),
    Append {
        id: String,
        delta: String,
    },
    Complete(Paragraph),
    Clear,
}

#[derive(Default)]
pub(super) struct Reply {
    completed: VecDeque<Paragraph>,
    bytes: usize,
    pub(super) ids: super::MessageIds,
    position: usize,
    current: Option<(String, Paragraph)>,
    panel: Option<Channel<Update>>,
}

impl Reply {
    pub(super) fn follow(&mut self, panel: Channel<Update>) {
        self.panel = Some(panel);
        if !self.completed.is_empty() || self.current.is_some() {
            self.send(Update::Replay {
                completed: self.completed.clone(),
                current: self.current.as_ref().map(|(_, item)| item.clone()),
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
        self.completed.clear();
        self.bytes = 0;
        self.position = 0;
        self.current = None;
        self.send(Update::Clear);
    }

    pub(super) fn observe(&mut self, method: &str, params: &Value) {
        let item = &params["item"];
        match method {
            "item/started" | "item/completed" if item["type"] == "agentMessage" => {
                let (Some(turn), Some(id), Some(text)) = (
                    params["turnId"].as_str(),
                    item["id"].as_str(),
                    item["text"].as_str(),
                ) else {
                    return;
                };
                let message = Paragraph {
                    turn_id: turn.to_owned(),
                    id: self.ids.assistant(turn, id, self.position),
                    text: text.to_owned(),
                    commentary: item["phase"] == "commentary",
                };
                if method == "item/started" {
                    self.current = Some((id.to_owned(), message.clone()));
                    self.send(Update::Start(message));
                } else if self
                    .current
                    .as_ref()
                    .is_some_and(|(raw, m)| raw == id && m.turn_id == turn)
                {
                    self.current = None;
                    self.send(Update::Complete(message.clone()));
                    if message.text.trim().is_empty() {
                        return;
                    }
                    self.position += 1;
                    // This is a short-lived replay buffer, not a second history.
                    self.bytes += message.bytes();
                    self.completed.push_back(message);
                    while self.bytes > super::server::MAX_FRAME as usize
                        || self.completed.len() > 256
                    {
                        self.bytes -= self.completed.pop_front().unwrap().bytes();
                    }
                }
            }
            "item/agentMessage/delta" => {
                let Some((raw, current)) = &mut self.current else {
                    return;
                };
                let Some(delta) = params["delta"].as_str() else {
                    return;
                };
                if params["itemId"] != *raw {
                    return;
                }
                // Oversize text is left to the bounded history reader.
                if current.text.len() + delta.len() > super::server::MAX_FRAME as usize {
                    self.current = None;
                    self.send(Update::Clear);
                    return;
                }
                current.text.push_str(delta);
                let id = current.id.clone();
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
            &json!({"turnId":"one","item":{"id":"a","type":"agentMessage","text":""}}),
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
            &json!({"turnId":"one","item":{"id":"a","type":"agentMessage","phase":"commentary","text":"输入为零。"}}),
        );
        reply.observe(
            "item/agentMessage/delta",
            &json!({"itemId":"a","delta":"late"}),
        );
        reply.observe(
            "item/started",
            &json!({"turnId":"one","item":{"id":"b","type":"agentMessage","text":"再看"}}),
        );
        reply.follow(channel("last"));
        reply.clear();
        reply.follow(channel("another turn"));
        assert_eq!(
            *events.lock().unwrap(),
            vec![
                json!(["first",{"type":"start","turnId":"one","id":"a","text":""}]),
                json!(["first",{"type":"append","id":"a","delta":"输入"}]),
                json!(["next",{"type":"replay","completed":[],"current":{"turnId":"one","id":"a","text":"输入"}}]),
                json!(["next",{"type":"append","id":"a","delta":"为零"}]),
                json!(["next",{"type":"complete","turnId":"one","id":"a","text":"输入为零。","commentary":true}]),
                json!(["next",{"type":"start","turnId":"one","id":"b","text":"再看"}]),
                json!(["last",{"type":"replay",
                    "completed":[{"turnId":"one","id":"a","text":"输入为零。","commentary":true}],
                    "current":{"turnId":"one","id":"b","text":"再看"}
                }]),
                json!(["last",{"type":"clear"}]),
            ]
        );
    }
}
