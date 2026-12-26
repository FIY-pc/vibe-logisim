//! A passive URL names one place. It grants no document read/write API.
//! Listener and places belong to a single, revocable desktop endpoint.
use super::{Grant, require_main};
use axum::{
    Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse},
    routing::{get, post},
};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    net::Ipv4Addr,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    net::TcpListener,
    sync::{OnceCell, oneshot},
    time::timeout,
};
use uuid::Uuid;
use vibe_workbench_host::{Host, external::Destination};

const UNAVAILABLE: &str = "无法打开电路位置。请检查原窗口与电路版本。";
const MAX_LINKS: usize = 128;

#[derive(Default)]
pub struct Replies(Mutex<HashMap<Uuid, oneshot::Sender<bool>>>);

#[tauri::command]
pub fn location_result(
    window: tauri::Window,
    replies: tauri::State<'_, Replies>,
    ticket: Uuid,
    ok: bool,
) -> Result<(), &'static str> {
    require_main(&window)?;
    if let Some(send) = replies.0.lock().map_err(|_| UNAVAILABLE)?.remove(&ticket) {
        let _ = send.send(ok);
    }
    Ok(())
}

// A transcript can contain arbitrary URLs. Match an existing registration
// in this window, without connecting to the address or starting a listener.
#[tauri::command]
pub async fn program_location(
    window: tauri::Window,
    settings: tauri::State<'_, super::Settings>,
    url: String,
    show: bool,
) -> Result<(), &'static str> {
    require_main(&window)?;
    const GONE: &str = "此窗口中的位置已失效，请让助手重新标出。";
    let (local, place) = {
        let endpoints = settings.endpoints.lock().map_err(|_| UNAVAILABLE)?;
        [endpoints.codex.as_ref(), endpoints.local.as_ref()]
            .into_iter()
            .flatten()
            .find_map(|endpoint| {
                let local = &endpoint.links.server.get()?.data;
                let key = location_key(&local.address, &url)?;
                Some((local.clone(), local.lookup(key)?))
            })
            .ok_or(GONE)?
    };
    // A passive transcript lookup never reads a circuit or its libraries.
    // Recheck the grant and the exact opening at the time of the click.
    if show {
        local.reveal(&place).await.map_err(|status| match status {
            StatusCode::GONE => GONE,
            StatusCode::CONFLICT => {
                "请切回原电路再试。如果已改图或重新打开过文件，请让助手重新标出。"
            }
            StatusCode::LOCKED => "请先完成工作台中的操作，再试一次。",
            _ => UNAVAILABLE,
        })?;
    }
    Ok(())
}

fn location_key<'a>(address: &str, url: &'a str) -> Option<&'a str> {
    let key = url.strip_prefix(&format!("http://{address}/#"))?;
    (key.len() == 32
        && key
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
    .then_some(key)
}

pub(super) struct Links {
    app: AppHandle,
    server: OnceCell<Server>,
}

struct Server {
    data: Arc<Local>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Local {
    app: AppHandle,
    host: Host,
    grant: Grant,
    connection: Value,
    address: String,
    places: Mutex<VecDeque<(String, Arc<Destination>)>>,
}

impl Links {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            server: OnceCell::new(),
        }
    }

    pub async fn open_or_register(
        &self,
        host: &Host,
        grant: &Grant,
        connection: &Value,
        place: Destination,
        show: bool,
    ) -> Result<Value, &'static str> {
        let server = self
            .server
            .get_or_try_init(|| async {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
                let data = Arc::new(Local {
                    app: self.app.clone(),
                    host: host.clone(),
                    grant: grant.clone(),
                    connection: connection.clone(),
                    address: listener.local_addr()?.to_string(),
                    places: Mutex::default(),
                });
                let router = Router::new()
                    .route("/", get(page))
                    .route("/open", post(open))
                    .layer(DefaultBodyLimit::max(64))
                    .with_state(Arc::downgrade(&data));
                let task = tokio::spawn(async move {
                    let _ = axum::serve(listener, router).await;
                });
                Ok::<_, std::io::Error>(Server { data, task })
            })
            .await
            .map_err(|_| UNAVAILABLE)?;
        let data = &server.data;
        let place = Arc::new(place);
        if show {
            data.reveal(&place).await.map_err(|_| UNAVAILABLE)?;
        }
        let key = Uuid::new_v4().simple().to_string();
        let mut places = data.places.lock().map_err(|_| UNAVAILABLE)?;
        if places.len() >= MAX_LINKS {
            places.pop_front();
        }
        places.push_back((key.clone(), place));
        Ok(serde_json::json!({"url": format!("http://{}/#{key}",data.address)}))
    }
}

impl Local {
    fn lookup(&self, key: &str) -> Option<Arc<Destination>> {
        self.places
            .lock()
            .ok()?
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, place)| place.clone())
    }

    async fn reveal(&self, place: &Destination) -> Result<(), StatusCode> {
        if !self.grant.permits(&self.connection) {
            return Err(StatusCode::GONE);
        }
        let mut payload = place
            .resolve(&self.host)
            .await
            .ok_or(StatusCode::CONFLICT)?;
        if !self.grant.permits(&self.connection) {
            return Err(StatusCode::GONE);
        }
        let window = self
            .app
            .get_webview_window("main")
            .ok_or(StatusCode::GONE)?;
        let ticket = Uuid::new_v4();
        payload["ticket"] = serde_json::json!(ticket);
        let replies = self.app.state::<Replies>();
        let (send, rx) = oneshot::channel();
        replies
            .0
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
            .insert(ticket, send);
        let accepted = window.emit("circuit-location", &payload).is_ok()
            && matches!(timeout(Duration::from_secs(5), rx).await, Ok(Ok(true)));
        replies
            .0
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
            .remove(&ticket);
        if !accepted {
            return Err(StatusCode::LOCKED);
        }
        // Marking is complete even when the compositor refuses activation.
        // Report what happened on the canvas, without claiming focus.
        if window.is_minimized().unwrap_or(true) {
            let _ = window.unminimize();
        }
        let _ = window.set_focus();
        Ok(())
    }
}

fn same_origin(headers: &HeaderMap, address: &str) -> bool {
    headers.get("host").is_some_and(|h| h == address)
        && headers
            .get("origin")
            .is_some_and(|h| h == format!("http://{address}").as_str())
        && headers.get("x-open-circuit").is_some_and(|h| h == "1")
}

async fn open(
    State(weak): State<Weak<Local>>,
    headers: HeaderMap,
    key: String,
) -> Result<StatusCode, StatusCode> {
    let local = weak.upgrade().ok_or(StatusCode::GONE)?;
    if !same_origin(&headers, &local.address) {
        return Err(StatusCode::FORBIDDEN);
    }
    let place = local.lookup(&key).ok_or(StatusCode::GONE)?;
    local.reveal(&place).await?;
    Ok(StatusCode::NO_CONTENT)
}

// Link previews fetch only the landing page. The fragment is never sent on
// GET, and a background fetch cannot move the user's view.
async fn page(State(weak): State<Weak<Local>>, headers: HeaderMap) -> impl IntoResponse {
    let Some(local) = weak.upgrade() else {
        return StatusCode::GONE.into_response();
    };
    if !headers
        .get("host")
        .is_some_and(|h| h == local.address.as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let activated = headers.get("sec-fetch-user").is_some_and(|v| v == "?1")
        && headers
            .get("sec-fetch-dest")
            .is_some_and(|v| v == "document");
    let nonce = Uuid::new_v4().simple().to_string();
    let policy = format!(
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'self'; style-src 'nonce-{nonce}'; script-src 'nonce-{nonce}'"
    );
    let html = include_str!("location.html")
        .replace("__NONCE__", &nonce)
        .replace("__ACTIVE__", if activated { "true" } else { "false" });
    (
        [
            ("cache-control", "no-store"),
            ("referrer-policy", "no-referrer"),
            ("content-security-policy", policy.as_str()),
        ],
        Html(html),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transcript_links_use_only_exact_endpoint_and_key() {
        let address = "127.0.0.1:22700";
        let key = "0123456789abcdef0123456789abcdef";
        let url = format!("http://{address}/#{key}");
        assert_eq!(location_key(address, &url), Some(key));
        for other in [
            url.replace("22700", "22701"),
            url.replace("http:", "https:"),
            url.replace("/#", "/open#"),
            url.replace("127.0.0.1", "localhost"),
            url.replace("127.0.0.1", "example.invalid@127.0.0.1"),
            url.replace(key, &key.to_ascii_uppercase()),
            format!("{url}?x"),
            format!("{url}#"),
        ] {
            assert_eq!(location_key(address, &other), None);
        }
    }

    #[test]
    fn only_the_local_landing_page_can_post() {
        let address = "127.0.0.1:22700";
        let mut h = HeaderMap::new();
        h.insert("host", address.parse().unwrap());
        h.insert("origin", "http://127.0.0.1:22700".parse().unwrap());
        assert!(!same_origin(&h, address));
        h.insert("x-open-circuit", "1".parse().unwrap());
        assert!(same_origin(&h, address));
        h.insert("origin", "http://127.0.0.1:22701".parse().unwrap());
        assert!(!same_origin(&h, address));
    }
}
