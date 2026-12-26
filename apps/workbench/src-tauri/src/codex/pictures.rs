//! A transcript may contain inline data or positions in Codex's own
//! history. Never open a filesystem path or fetch a remote URL from it.
use super::{ClientPool, INVALID, queue, server::Failure, thread_id};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const UNAVAILABLE: &str = "附图暂时无法载入。";

// Only for oversized, single-entry previews. Queue listings and older
// histories can inline original files. Compact one large base64 run while
// preserving all quotes, escapes, IDs and text. A quoted "url" in message
// text has escaped quotes and cannot match. Always parse the resulting JSON.
pub(super) fn omit_image_data(frame: &mut Vec<u8>) -> bool {
    let text = match std::str::from_utf8(frame) {
        Ok(s) => s,
        Err(e) if e.error_len().is_none() => {
            std::str::from_utf8(&frame[..e.valid_up_to()]).unwrap()
        }
        Err(_) => return false,
    };
    let key = r#""url":"data:image/"#;
    for (offset, _) in text.match_indices(key) {
        let value = &text[offset + key.len()..];
        let Some(data) = ["png;base64,", "jpeg;base64,", "webp;base64,", ","]
            .iter()
            .find_map(|prefix| value.strip_prefix(prefix))
        else {
            continue;
        };
        let payload = data.split('"').next().unwrap_or_default();
        if payload.len() >= 64 * 1024
            && payload
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        {
            let start = text.len() - data.len();
            // Never mistake a suffix in the next buffer for a valid image.
            // A comma directly after the slash keeps the marker invalid
            // and allows another large run of the same URL to be omitted.
            frame.splice(offset + key.len()..start + payload.len(), [b',']);
            return true;
        }
    }
    false
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageRef {
    turn_id: String,
    item_id: String,
    index: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_key: Option<String>,
}

impl ImageRef {
    fn valid(&self) -> bool {
        queue::check_id(&self.turn_id).is_ok()
            && queue::check_id(&self.item_id).is_ok()
            && self
                .source_key
                .as_deref()
                .is_none_or(|key| queue::check_id(key).is_ok())
    }
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Picture {
    Inline(String),
    Deferred(ImageRef),
    Unavailable,
}

fn inline(value: &Value) -> Option<String> {
    let url = value.as_str()?;
    if url.starts_with("data:image/,") {
        return None;
    }
    queue::check_image(url).ok()?;
    Some(url.to_owned())
}

pub(super) fn pictures(turn: &Value, item: &Value) -> Vec<Picture> {
    item["content"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter(|(_, part)| {
            part["type"] == "image"
                && (part["imageRef"].is_object()
                    || part["url"]
                        .as_str()
                        .is_some_and(|u| u.starts_with("data:image/")))
        })
        .take(8)
        .map(|(index, part)| {
            if let Ok(image) = ImageRef::deserialize(&part["imageRef"])
                && image.valid()
                && turn["id"] == image.turn_id
                && item["id"] == image.item_id
                && index == image.index as usize
            {
                return Picture::Deferred(image);
            }
            inline(&part["url"]).map_or(Picture::Unavailable, Picture::Inline)
        })
        .collect()
}

#[tauri::command]
pub async fn codex_thread_image(
    window: tauri::Window,
    pool: tauri::State<'_, ClientPool>,
    link: String,
    image: ImageRef,
) -> Result<Option<String>, &'static str> {
    if window.label() != "main" || !image.valid() {
        return Err(INVALID);
    }
    let thread = thread_id(&link)?;
    let mut params = json!(image);
    params["threadId"] = json!(thread);
    pool.run(UNAVAILABLE, async move |client| {
        match client.request("thread/images/read", params).await {
            Ok(response) => inline(&response["url"]).map(Some).ok_or(UNAVAILABLE),
            Err(Failure::ReplyTooLarge) => Ok(None),
            Err(_) => Err(UNAVAILABLE),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_elision_can_span_buffers_but_never_crosses_a_line() {
        let mut bytes = br#"{"url":"data:image/webp;base64,"#.to_vec();
        bytes.extend(vec![b'/'; 128 * 1024]);
        assert!(omit_image_data(&mut bytes));
        assert_eq!(bytes, br#"{"url":"data:image/,"#);
        bytes.extend(vec![b'+'; 128 * 1024]);
        bytes.extend(b"\n");
        assert!(!omit_image_data(&mut bytes));
    }

    #[test]
    fn image_refs_keep_the_full_input_index_and_only_safe_fields() {
        let inline_png = "data:image/png;base64,iVBORw0KGgo=";
        let position = json!({"turnId":"turn","itemId":"item","index":2,"sourceKey":"client:1"});
        let item = json!({"id":"item","content":[
            {"type":"text","text":"question"},
            {"type":"image","url":inline_png},
            {"type":"image","imageRef":position,"detail":"private"},
            {"type":"image","url":"https://example.invalid/image.png"},
            {"type":"image","imageRef":position},
            {"type":"image","url":"file:///private.png"}
        ]});
        let encoded = serde_json::to_value(pictures(&json!({"id":"turn"}), &item)).unwrap();
        assert_eq!(encoded, json!([inline_png, position, null]));
        assert_eq!(
            serde_json::to_value(pictures(&json!({"id":"different"}), &item)).unwrap(),
            json!([inline_png, null, null])
        );
    }
}
