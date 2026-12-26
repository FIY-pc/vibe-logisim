//! All operations address the original queue, not a local copy of it.
//! A queue ID does not identify a turn or a transcript message.
use super::server::{self, Client, Failure};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

pub(super) const ADD_UNCERTAIN: &str =
    "无法确认是否已排队。请先核对待发消息和对话记录，以免重复发送。";
pub(super) const UPDATE_UNCERTAIN: &str = "无法确认修改结果。请重新查看待发消息和对话记录。";
pub(super) const DELETE_UNCERTAIN: &str = "无法确认是否已撤回。请重新查看待发消息和对话记录。";
const UNAVAILABLE: &str = "此版本的 Codex CLI 不支持管理待发消息。";
const LIST_FAILED: &str = "无法读取待发消息。请稍后重试。";
const TOO_LARGE: &str = "待发消息过大，无法完整显示队列。打开原对话可能会开始执行。";
const STALE: &str = "这条消息已不在待发列表中。请查看对话记录。";
const CHANGED: &str = "这条消息已经改过。请核对最新内容后再修改。";
const READ_ONLY: &str = "只能修改单段纯文字消息。";

#[derive(Serialize)]
pub struct QueuedMessage {
    pub(super) id: String,
    #[serde(skip)]
    pub(super) client_id: Option<String>,
    text: String,
    editable: bool,
}

pub(super) fn check_text(text: &str) -> Result<(), &'static str> {
    // Keep the composer limit and headroom for Windows CLI argument quoting.
    if text.trim().is_empty() || text.contains('\0') || text.encode_utf16().count() > 12_000 {
        return Err("请发送不超过 12000 字的文字。");
    }
    Ok(())
}

pub(super) fn check_id(id: &str) -> Result<(), &'static str> {
    if id.trim().is_empty() || id.len() > 256 || id.chars().any(char::is_control) {
        return Err("无法识别这条待发消息。");
    }
    Ok(())
}

fn input(text: &str) -> Value {
    submission(text, &[])
}

// Bound the request and echoed receipt below the transport frame size.
// Only inline image data may cross this boundary.
pub(super) fn check_images(images: &[String]) -> Result<(), &'static str> {
    if images.len() > 8 || images.iter().map(String::len).sum::<usize>() > 6 * 1024 * 1024 {
        return Err("图片过大或过多，请缩小或分开发送。");
    }
    for url in images {
        check_image(url)?;
    }
    Ok(())
}

pub(super) fn check_image(url: &str) -> Result<(), &'static str> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let (prefix, data) = url.split_once(',').ok_or("图片无法读取")?;
    let bytes = STANDARD.decode(data).map_err(|_| "图片无法读取")?;
    if !match prefix {
        "data:image/png;base64" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "data:image/jpeg;base64" => bytes.starts_with(b"\xff\xd8\xff"),
        "data:image/webp;base64" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    } {
        return Err("请使用 PNG、JPEG 或 WebP 图片。");
    }
    Ok(())
}

fn submission(text: &str, images: &[String]) -> Value {
    let mut parts = vec![json!({"type":"text","text":text,"text_elements":[]})];
    parts.extend(images.iter().map(|url| json!({"type":"image","url":url})));
    Value::Array(parts)
}

fn message(item: &Value) -> Result<QueuedMessage, &'static str> {
    let id = item["id"].as_str().ok_or(LIST_FAILED)?;
    check_id(id)?;
    let parts = item["input"].as_array().ok_or(LIST_FAILED)?;
    let mut lines = Vec::new();
    for part in parts {
        lines.push(match part["type"].as_str() {
            Some("text") => part["text"].as_str().ok_or(LIST_FAILED)?,
            Some("image" | "localImage") => "〔图片〕",
            Some("audio" | "localAudio") => "〔音频〕",
            Some("skill" | "mention") => "〔引用〕",
            _ => "〔附件〕",
        });
    }
    let text = lines.join("\n");
    // An update replaces the entire input. Only allow a payload we can
    // reproduce losslessly, including any inline text elements.
    let editable = parts.len() == 1 && check_text(&text).is_ok() && item["input"] == input(&text);
    Ok(QueuedMessage {
        client_id: item["clientUserMessageId"].as_str().map(str::to_owned),
        id: id.to_owned(),
        text: if text.trim().is_empty() {
            "〔非文字消息〕".into()
        } else {
            text
        },
        editable,
    })
}

#[derive(Default)]
struct Queue {
    entries: Vec<QueuedMessage>,
    ids: HashSet<String>,
    cursors: HashSet<String>,
}

impl Queue {
    fn append(&mut self, page: Value) -> Result<Option<String>, &'static str> {
        for item in page["data"].as_array().ok_or(LIST_FAILED)? {
            let entry = message(item)?;
            if !self.ids.insert(entry.id.clone()) {
                return Err(LIST_FAILED);
            }
            self.entries.push(entry);
        }
        match &page["nextCursor"] {
            Value::Null => Ok(None),
            Value::String(c)
                if !c.is_empty() && c.len() <= 4096 && self.cursors.insert(c.clone()) =>
            {
                Ok(Some(c.clone()))
            }
            _ => Err(LIST_FAILED),
        }
    }
}

fn can_update(queue: &[QueuedMessage], id: &str, original: &str) -> Result<(), &'static str> {
    match queue.iter().find(|m| m.id == id) {
        None => Err(STALE),
        Some(m) if !m.editable => Err(READ_ONLY),
        Some(m) if m.text != original => Err(CHANGED),
        Some(_) => Ok(()),
    }
}

fn deleted(response: &Value) -> Result<(), &'static str> {
    match response["deleted"].as_bool() {
        Some(true) => Ok(()),
        Some(false) => Err(STALE),
        None => Err(DELETE_UNCERTAIN),
    }
}

impl Client {
    // An empty first page only establishes an idle queue if it is also
    // the last page. No need to read the remaining attachments here.
    pub(super) async fn queue_head(
        &mut self,
        thread: Uuid,
    ) -> Result<Option<QueuedMessage>, &'static str> {
        let page = self
            .request("thread/queue/list", json!({"threadId":thread,"limit":1}))
            .await
            .map_err(|err| match err {
                Failure::ReplyTooLarge => TOO_LARGE,
                Failure::Unsupported => UNAVAILABLE,
                _ => LIST_FAILED,
            })?;
        let mut queue = Queue::default();
        let next = queue.append(page)?;
        if queue.entries.len() > 1 || (queue.entries.is_empty() && next.is_some()) {
            return Err(LIST_FAILED);
        }
        Ok(queue.entries.pop())
    }

    pub(super) async fn queue_list(
        &mut self,
        thread: Uuid,
    ) -> Result<Option<Vec<QueuedMessage>>, &'static str> {
        let mut queue = Queue::default();
        let mut cursor = None;
        let mut limit = if self.narrow_queue == Some(thread) {
            1
        } else {
            24
        };
        loop {
            let page = match self
                .request(
                    "thread/queue/list",
                    json!({
                        "threadId":thread, "limit":limit, "cursor":cursor
                    }),
                )
                .await
            {
                Ok(page) => page,
                Err(Failure::Unsupported) if cursor.is_none() => return Ok(None),
                Err(Failure::ReplyTooLarge) if limit > 1 => {
                    // Retry only this read, on exactly the same cursor.
                    limit = 1;
                    self.narrow_queue = Some(thread);
                    continue;
                }
                Err(Failure::ReplyTooLarge) => return Err(TOO_LARGE),
                Err(_) => return Err(LIST_FAILED),
            };
            cursor = queue.append(page)?;
            if cursor.is_none() {
                if limit == 1 && queue.entries.is_empty() {
                    self.narrow_queue = None;
                }
                return Ok(Some(queue.entries));
            }
        }
    }

    pub(super) async fn queue_add(
        &mut self,
        thread: Uuid,
        text: &str,
        images: &[String],
    ) -> Result<QueuedMessage, &'static str> {
        let client_id = Uuid::new_v4();
        let response = self
            .request(
                "thread/queue/add",
                json!({
                    "threadId":thread, "clientUserMessageId":client_id, "input":submission(text,images)
                }),
            )
            .await;
        let result = match response {
            Ok(result) => result,
            // Only a definitive "method not found" allows the legacy command.
            // No second submission after a rejection, timeout or lost receipt.
            Err(Failure::Unsupported) => {
                if !images.is_empty() {
                    return Err("当前 Codex 不能接收图片，消息未发送。");
                }
                let id = server::legacy_queue(&self.program, thread, text).await?;
                return Ok(QueuedMessage {
                    client_id: None,
                    id: id.to_string(),
                    text: text.to_owned(),
                    editable: false,
                });
            }
            Err(_) => return Err(ADD_UNCERTAIN),
        };
        let item = &result["queuedSubmission"];
        let entry = message(item).map_err(|_| ADD_UNCERTAIN)?;
        if item["clientUserMessageId"] != client_id.to_string()
            || entry.text != format!("{text}{}", "\n〔图片〕".repeat(images.len()))
        {
            return Err(ADD_UNCERTAIN);
        }
        Ok(entry)
    }

    pub(super) async fn queue_update(
        &mut self,
        thread: Uuid,
        id: &str,
        original: &str,
        text: &str,
    ) -> Result<QueuedMessage, &'static str> {
        // The UI's copy may be old. Check the current ID and shape directly
        // before replacing input. The protocol has no compare-and-set token.
        can_update(
            &self.queue_list(thread).await?.ok_or(UNAVAILABLE)?,
            id,
            original,
        )?;
        let response = self
            .request(
                "thread/queue/update",
                json!({
                    "threadId":thread, "queuedSubmissionId":id, "input":input(text)
                }),
            )
            .await
            .map_err(|e| match e {
                Failure::Unsupported => UNAVAILABLE,
                Failure::MissingSubmission => STALE,
                _ => UPDATE_UNCERTAIN,
            })?;
        let entry = message(&response["queuedSubmission"]).map_err(|_| UPDATE_UNCERTAIN)?;
        if entry.id != id || entry.text != text {
            return Err(UPDATE_UNCERTAIN);
        }
        Ok(entry)
    }

    pub(super) async fn queue_delete(
        &mut self,
        thread: Uuid,
        id: &str,
    ) -> Result<(), &'static str> {
        let response = self
            .request(
                "thread/queue/delete",
                json!({
                    "threadId":thread, "queuedSubmissionId":id
                }),
            )
            .await
            .map_err(|e| match e {
                Failure::Unsupported => UNAVAILABLE,
                Failure::MissingSubmission => STALE,
                _ => DELETE_UNCERTAIN,
            })?;
        deleted(&response)
    }
}

#[cfg(test)]
mod tests {
    use super::super::pictures::omit_image_data;
    use super::*;

    #[test]
    fn oversized_preview_never_rewrites_quoted_text_or_attachment_identity() {
        let blob = "A".repeat(128 * 1024);
        let text = format!(r#"示例 {{"url":"data:image/png;base64,{blob}"}}"#);
        let mut frame = serde_json::to_vec(&json!({
            "input":[{"type":"text","text":text},{"type":"image","url":format!("data:image/png;base64,{blob}")}],
            "id":"original","clientUserMessageId":"first"
        })).unwrap();
        assert!(omit_image_data(&mut frame));
        assert!(!omit_image_data(&mut frame));
        let preview = message(&serde_json::from_slice(&frame).unwrap()).unwrap();
        assert_eq!(preview.text, format!("{text}\n〔图片〕"));
        assert_eq!(preview.id, "original");
        assert_eq!(preview.client_id.as_deref(), Some("first"));
        assert!(!preview.editable);
    }

    #[test]
    fn pictures_are_inline_and_cannot_be_overwritten_as_text() {
        let images = vec!["data:image/png;base64,iVBORw0KGgo=".to_owned()];
        assert!(check_images(&images).is_ok());
        assert!(check_images(&["file:///source".into()]).is_err());
        assert!(check_images(&vec![images[0].clone(); 9]).is_err());
        let parts = submission("问题", &images);
        let queued = message(&json!({"id":"one","input":parts})).unwrap();
        assert_eq!(queued.text, "问题\n〔图片〕");
        assert!(!queued.editable);
    }

    #[test]
    fn only_a_lossless_text_replacement_is_editable() {
        let mut item = json!({"id":"one", "input":input("question"), "responsesapiClientMetadata":{"hidden":"private"}});
        assert_eq!(
            serde_json::to_value(message(&item).unwrap()).unwrap(),
            json!({
                "id":"one", "text":"question", "editable":true
            })
        );
        for parts in [
            json!([{"type":"text","text":"hi","text_elements":[{"placeholder":"private"}]}]),
            json!([{"type":"text","text":"hi","text_elements":[]},{"type":"localImage","path":"private"}]),
            json!([{"type":"text","text":"a"},{"type":"text","text":"b"}]),
            json!([{"type":"mention","name":"tool","path":"private"}]),
            json!([{"type":"text","text":"hi","text_elements":[],"future":"private"}]),
        ] {
            item["input"] = parts;
            let entry = message(&item).unwrap();
            assert!(!entry.text.contains("private"));
            assert_eq!(can_update(&[entry], "one", "hi"), Err(READ_ONLY));
        }
        assert!(check_text("\n\t ").is_err());
        assert!(check_text("a\0b").is_err());
        assert!(check_text(&"😃".repeat(6001)).is_err());
    }

    #[test]
    fn queue_paging_preserves_duplicate_text_and_rejects_cursor_loops() {
        let mut queue = Queue::default();
        let page = |id: &str, next: Option<&str>| {
            json!({
                "data":[{"id":id,"input":input("same")}],"nextCursor":next
            })
        };
        assert_eq!(
            queue.append(page("one", Some("next"))).unwrap().as_deref(),
            Some("next")
        );
        assert_eq!(queue.append(page("two", None)).unwrap(), None);
        assert_eq!(queue.entries[0].id, "one");
        assert_eq!(queue.entries[1].id, "two");
        assert_eq!(can_update(&queue.entries, "two", "same"), Ok(()));
        assert_eq!(can_update(&queue.entries, "two", "same "), Err(CHANGED));
        assert_eq!(can_update(&queue.entries, "gone", "same"), Err(STALE));
        assert!(queue.append(page("three", Some("next"))).is_err());
        assert!(queue.append(page("two", None)).is_err());
    }

    #[test]
    fn deletion_needs_explicit_confirmation() {
        assert_eq!(deleted(&json!({"deleted":true})), Ok(()));
        assert_eq!(deleted(&json!({"deleted":false})), Err(STALE));
        assert_eq!(deleted(&json!({})), Err(DELETE_UNCERTAIN));
    }
}
