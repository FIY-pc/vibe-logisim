//! A place in one opening of a circuit. Keeping it does not retain a Program,
//! its private draft, or its authority to edit the user's project.
use super::{Host, LibrarySnapshot};
use serde_json::Value;
use uuid::Uuid;
use vibe_circuit_document::Revision;

pub struct Destination {
    pub(super) id: String,
    pub(super) opening: Uuid,
    pub(super) revision: String,
    pub(super) libraries: LibrarySnapshot,
    pub(super) geometry: Value,
}

impl Destination {
    async fn current(&self, host: &Host) -> Option<Revision> {
        let workspace = host.workspace.lock().await;
        if workspace.active.as_ref()? != &self.id {
            return None;
        }
        let doc = workspace.get(&self.id).ok()?;
        (doc.instance() == self.opening && doc.revision() == self.revision).then(|| doc.snapshot())
    }

    /// Canvas IDs are reused on reopen. Never resolve a place by name, by
    /// revision alone, or by whatever instance the reader is now viewing.
    pub async fn resolve(&self, host: &Host) -> Option<Value> {
        let snapshot = self.current(host).await?;
        // A library may be large or reside on a slow volume. Keep the editor
        // responsive and check the opening again after the file reads.
        let libraries = tokio::task::spawn_blocking(move || LibrarySnapshot::read(&snapshot))
            .await
            .ok()?
            .ok()?;
        if libraries != self.libraries {
            return None;
        }
        self.current(host).await?;
        let mut payload = self.geometry.clone();
        payload["id"] = Value::String(self.id.clone());
        payload["revision"] = Value::String(self.revision.clone());
        Some(payload)
    }
}
