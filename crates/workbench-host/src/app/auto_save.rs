//! The preference affects future structural edits, including undo. Changing it
//! never flushes a draft, chooses a destination, or affects session recovery.
use crate::{Host, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

const FILE: &str = "auto-save.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum AutoSaveMode {
    Off,
    #[default]
    Project,
    All,
}
impl AutoSaveMode {
    pub(crate) fn load(state: &Path) -> Self {
        match std::fs::read(state.join(FILE)) {
            Ok(data) => serde_json::from_slice(&data).unwrap_or(Self::Off),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(_) => Self::Off,
        }
    }
    pub(crate) fn applies(self, path: Option<&Path>, project: bool) -> bool {
        path.is_some() && (self == Self::All || (self == Self::Project && project))
    }
}

impl Host {
    pub(crate) fn auto_save_mode(&self) -> AutoSaveMode {
        *self.auto_save.lock().unwrap()
    }
    pub(crate) async fn set_auto_save_mode(&self, mode: AutoSaveMode) -> Result<()> {
        // A reviewed write must be approved under the same policy as its preview.
        let _gate = self.history_gate.lock().await;
        if mode == self.auto_save_mode() {
            return Ok(());
        }
        super::atomic_json(&self.state.join(FILE), &mode)?;
        let mut previews = self.logic_previews.lock().await;
        *self.auto_save.lock().unwrap() = mode;
        *previews = Default::default();
        self.programs.each(|e| e.invalidate_previews());
        Ok(())
    }
}
