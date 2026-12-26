//! The thread picker sends the title query to the existing local index.
//! Only the selected thread is subsequently read.
use super::{PREFIX, server::Client};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
    time::UNIX_EPOCH,
};
use uuid::Uuid;

const UNAVAILABLE: &str = "无法查找对话。请检查 Codex CLI 版本，或粘贴对话链接。";

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPage {
    threads: Vec<Thread>,
    next_cursor: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Thread {
    link: String,
    title: String,
    updated_at: i64,
}

// Only an explicit local or key-based login can use the unscoped index.
// A missing field, an unknown login mode or a failed lookup must not widen it.
fn account_scope(status: &Value) -> Result<bool, &'static str> {
    match status.get("authMethod") {
        Some(Value::Null) => Ok(false),
        Some(Value::String(mode)) => match mode.as_str() {
            "chatgpt" | "chatgptAuthTokens" => Ok(true),
            "apikey" | "bedrockApiKey" | "bedrockAccessKeys" => Ok(false),
            _ => Err(UNAVAILABLE),
        },
        _ => Err(UNAVAILABLE),
    }
}

fn search_params(query: &str, cursor: Option<String>, current_account: bool) -> Value {
    json!({
        "useStateDbOnly": true,
        "currentAccountOnly": current_account,
        "modelProviders": [],
        "searchTerm": (!query.is_empty()).then_some(query),
        "sortKey": "updated_at",
        "sortDirection": "desc",
        "limit": 24,
        "cursor": cursor
    })
}

fn page(result: Value, query: &str) -> Result<ThreadPage, &'static str> {
    let term = query.to_lowercase();
    let mut threads = Vec::new();
    for row in result["data"].as_array().ok_or(UNAVAILABLE)? {
        let id =
            Uuid::try_parse(row["id"].as_str().ok_or(UNAVAILABLE)?).map_err(|_| UNAVAILABLE)?;
        if id.is_nil() {
            return Err(UNAVAILABLE);
        }
        // "preview" can contain an entire private message. Never return it,
        // even as a fallback for threads without a name.
        let title = row["name"]
            .as_str()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or("未命名对话");
        // Some app-servers match the preview as well as the title.
        if !term.is_empty() && !title.to_lowercase().contains(term.as_str()) {
            continue;
        }
        threads.push(Thread {
            link: format!("{PREFIX}{id}"),
            title: title.to_owned(),
            updated_at: row["updatedAt"].as_i64().ok_or(UNAVAILABLE)?,
        });
    }
    Ok(ThreadPage {
        threads,
        next_cursor: result["nextCursor"].as_str().map(str::to_owned),
    })
}

pub(super) const HISTORY_ERROR: &str = "暂时无法读取本工程的 Codex 对话。";

// Older servers can silently ignore an unknown field. 0.179 is the first
// version verified here with includedThreadIds and currentAccountOnly.
pub(super) fn supports_scoped_lists(init: &Value) -> bool {
    let Some(version) = init["userAgent"]
        .as_str()
        .and_then(|ua| ua.split_once('/'))
        .and_then(|(_, tail)| tail.split_whitespace().next())
    else {
        return false;
    };
    let mut parts = version.split('.');
    matches!((parts.next(),parts.next()), (Some("0"), Some(minor)) if minor.parse::<u32>().is_ok_and(|n| n >= 179))
}

// Keep *only* a local reference and the time it was last used here.
// A thread may be useful in several projects without belonging to any of
// their writer directories. Editing it elsewhere does not reorder this list.
pub(super) fn remember(root: &Path, mode: &str, id: Uuid) -> std::io::Result<()> {
    let dir = root.join(mode);
    fs::create_dir_all(&dir)?;
    fs::write(dir.join(id.to_string()), [])
}

fn recent(dir: &Path) -> std::io::Result<HashMap<Uuid, i64>> {
    let entries = match fs::read_dir(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(HashMap::new()),
        other => other?,
    };
    let mut ids = HashMap::new();
    for item in entries {
        let entry = item?;
        if let Ok(id) = Uuid::try_parse(&entry.file_name().to_string_lossy())
            && !id.is_nil()
            && entry.file_type()?.is_file()
        {
            let used = entry
                .metadata()?
                .modified()?
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default();
            ids.insert(id, used.as_secs() as i64);
        }
    }
    Ok(ids)
}

fn audience(status: &Value) -> Result<&'static str, &'static str> {
    if account_scope(status)? {
        return Ok("chatgpt");
    }
    match status["authMethod"].as_str() {
        Some("apikey") => Ok("apikey"),
        Some("bedrockApiKey" | "bedrockAccessKeys") => Ok("bedrock"),
        None if status["requiresOpenaiAuth"] == false => Ok("local"),
        _ => Err(HISTORY_ERROR),
    }
}

impl Client {
    pub(super) async fn history_audience(&mut self) -> Result<&'static str, &'static str> {
        let status = self
            .request(
                "getAuthStatus",
                json!({"includeToken":false,"refreshToken":false}),
            )
            .await
            .map_err(|_| HISTORY_ERROR)?;
        audience(&status)
    }

    pub(super) async fn workspace_threads(
        &mut self,
        root: &Path,
    ) -> Result<ThreadPage, &'static str> {
        if !self.scoped_lists {
            return Err("此版本的 Codex 需要从下方入口查找对话。");
        }
        let mode = self.history_audience().await?;
        let used = recent(&root.join(mode)).map_err(|_| HISTORY_ERROR)?;
        let ids: Vec<Uuid> = used.keys().copied().collect();
        let mut out = ThreadPage::default();
        // The protocol accepts at most 100 IDs. Always repeat the restriction
        // on subsequent pages and check it again before exposing any title.
        for group in ids.chunks(100) {
            let mut cursor = None;
            let mut seen = HashSet::new();
            let mut remaining: HashSet<_> = group.iter().copied().collect();
            loop {
                let mut params = search_params("", cursor, mode == "chatgpt");
                params["includedThreadIds"] = json!(group);
                params["limit"] = json!(group.len());
                let result = self
                    .request("thread/list", params)
                    .await
                    .map_err(|_| HISTORY_ERROR)?;
                let batch = page(result, "")?;
                for mut item in batch.threads {
                    let id = super::thread_id(&item.link)?;
                    if !remaining.remove(&id) {
                        return Err(HISTORY_ERROR);
                    }
                    item.updated_at = used[&id];
                    out.threads.push(item);
                }
                let Some(next) = batch.next_cursor else { break };
                if remaining.is_empty() || !seen.insert(next.clone()) {
                    return Err(HISTORY_ERROR);
                }
                cursor = Some(next);
            }
        }
        out.threads.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.link.cmp(&b.link))
        });
        Ok(out)
    }

    pub(super) async fn threads(
        &mut self,
        query: &str,
        mut cursor: Option<String>,
    ) -> Result<ThreadPage, &'static str> {
        // account/read may wait on remote profile data even without a token
        // refresh. The local index only needs the login mode, never a token.
        let current_account = account_scope(
            &self
                .request(
                    "getAuthStatus",
                    json!({"includeToken": false, "refreshToken": false}),
                )
                .await
                .map_err(|_| UNAVAILABLE)?,
        )?;
        // A whole page can be preview-only hits. Keep the picker on a
        // nonempty page or a genuine end-of-list, even for the first search.
        let mut seen = HashSet::new();
        loop {
            if let Some(c) = &cursor
                && !seen.insert(c.clone())
            {
                return Err(UNAVAILABLE);
            }
            let result = self
                .request("thread/list", search_params(query, cursor, current_account))
                .await
                .map_err(|_| UNAVAILABLE)?;
            let batch = page(result, query)?;
            if !batch.threads.is_empty() || batch.next_cursor.is_none() {
                return Ok(batch);
            }
            cursor = batch.next_cursor;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_servers_or_unknown_signins_never_widen_a_project_lookup() {
        for ua in ["", "client", "client/0.178.8", "client/unknown"] {
            assert!(!supports_scoped_lists(&json!({"userAgent":ua})));
        }
        assert!(supports_scoped_lists(
            &json!({"userAgent":"cli/0.179.0 (linux)"})
        ));
        assert!(audience(&json!({"authMethod":null,"requiresOpenaiAuth":true})).is_err());
        assert!(audience(&json!({})).is_err());
        assert_eq!(
            audience(&json!({"authMethod":null,"requiresOpenaiAuth":false})),
            Ok("local")
        );
        assert_ne!(
            audience(&json!({"authMethod":"apikey"})),
            audience(&json!({"authMethod":"chatgpt"}))
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn project_lookup_only_sends_accepted_links_and_rejects_unrelated_replies() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        let cli = root.join("cli");
        let path = root.join("history");
        let a = Uuid::from_u128(1);
        let b = Uuid::from_u128(2);
        let excluded = Uuid::from_u128(3);
        remember(&path, "chatgpt", a).unwrap();
        remember(&path, "chatgpt", b).unwrap();
        remember(&path, "chatgpt", a).unwrap();
        remember(&path, "apikey", excluded).unwrap();
        assert_eq!(recent(&path.join("chatgpt")).unwrap().len(), 2);
        assert_eq!(
            fs::metadata(path.join("chatgpt").join(a.to_string()))
                .unwrap()
                .len(),
            0
        );
        // Each request must explicitly include the same two IDs. A server
        // returning any other ID must never populate the project list.
        fs::write(&cli, r#"#!/bin/sh
set -eu
read -r req
echo '{"id":1,"result":{"userAgent":"test/0.179.0"}}'
read -r init
read -r req
case "$req" in *'"includeToken":false'*) ;; *) exit 1;; esac
echo '{"id":2,"result":{"authMethod":"chatgpt"}}'
for page in 3 4; do
  read -r req
  printf '%s\n' "$req" >> "$0.calls"
  if [ "$page" = 3 ]; then
    echo '{"id":3,"result":{"data":[{"id":"00000000-0000-0000-0000-000000000001","name":"A","updatedAt":1}],"nextCursor":"next"}}'
  else
    cat "$0.last"
  fi
done
"#).unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        for id in [b, excluded, a] {
            let response = json!({"id":4,"result":{"data":[{"id":id,"name":null,"preview":"private","updatedAt":99}]}});
            fs::write(cli.with_extension("last"), format!("{response}\n")).unwrap();
            let mut client = Client::open(&cli).await.unwrap();
            let result = client.workspace_threads(&path).await;
            client.close().await;
            if id == b {
                let list = result.unwrap();
                assert_eq!(list.threads.len(), 2);
                assert!(!serde_json::to_string(&list).unwrap().contains("private"));
            } else {
                assert!(result.is_err());
            }
        }
        let calls = fs::read_to_string(cli.with_extension("calls")).unwrap();
        assert_eq!(calls.lines().count(), 6);
        for (i, line) in calls.lines().enumerate() {
            let req: Value = serde_json::from_str(line).unwrap();
            assert_eq!(req["method"], "thread/list");
            let params = &req["params"];
            assert_eq!(params["currentAccountOnly"], true);
            assert_eq!(params["useStateDbOnly"], true);
            assert_eq!(params["cursor"].as_str(), (i % 2 != 0).then_some("next"));
            let ids: HashSet<Uuid> =
                serde_json::from_value(params["includedThreadIds"].clone()).unwrap();
            assert_eq!(ids, HashSet::from([a, b]));
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_explicit_local_auth_uses_the_unscoped_index() {
        for mode in ["chatgpt", "chatgptAuthTokens"] {
            assert_eq!(account_scope(&json!({"authMethod": mode})), Ok(true));
        }
        for mode in ["apikey", "bedrockApiKey", "bedrockAccessKeys"] {
            assert_eq!(account_scope(&json!({"authMethod": mode})), Ok(false));
        }
        assert_eq!(account_scope(&json!({"authMethod": null})), Ok(false));
        for invalid in [
            json!({}),
            json!({"account": null}),
            json!({"authMethod": false}),
            json!({"authMethod": "unknown"}),
        ] {
            assert!(account_scope(&invalid).is_err());
        }
    }

    #[test]
    fn search_uses_index_and_projects_only_title_time_and_link() {
        let params = search_params("Adder", Some("older".into()), true);
        assert_eq!(params["useStateDbOnly"], true);
        assert_eq!(params["currentAccountOnly"], true);
        assert_eq!(params["searchTerm"], "Adder");
        assert_eq!(params["cursor"], "older");
        assert!(params.get("cwd").is_none());
        assert!(search_params("", None, false)["searchTerm"].is_null());
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let rows = json!({
            "data": [
                {"id":first, "name":" Adder ", "updatedAt":1234, "preview":"hidden", "path":"private"},
                {"id":second, "name":null, "updatedAt":1200, "preview":"secret", "cwd":"private"}
            ],
            "nextCursor":"more"
        });
        let preview = page(rows.clone(), "hidden").unwrap();
        assert!(preview.threads.is_empty());
        assert_eq!(preview.next_cursor.as_deref(), Some("more"));
        assert_eq!(page(rows.clone(), "addER").unwrap().threads.len(), 1);
        let batch = page(rows, "").unwrap();
        assert_eq!(
            serde_json::to_value(batch).unwrap(),
            json!({
                "threads":[
                    {"link":format!("{PREFIX}{first}"),"title":"Adder","updatedAt":1234},
                    {"link":format!("{PREFIX}{second}"),"title":"未命名对话","updatedAt":1200}
                ],
                "nextCursor":"more"
            })
        );
        assert!(page(json!({"data":[{"id":"invalid","updatedAt":1234}]}), "").is_err());
    }
}
