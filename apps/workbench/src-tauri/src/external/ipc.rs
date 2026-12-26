//! Header for one-off invitations. Window programs have their own handshake.
use serde::{Deserialize, Serialize};
use uuid::Uuid;
pub(super) use vibe_circuit_sdk::ipc::{Client, Listener, connect, receive, send};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Hello {
    pub invitation: Uuid,
    pub client: String,
}

pub(super) type Reply = Result<serde_json::Value, String>;
