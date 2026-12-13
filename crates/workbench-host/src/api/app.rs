//! The application itself: update feedback and diagnostics.
use super::{Effect::*, Meta};
use crate::{AutoSaveMode, Host, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum AppRequest {
    PrepareOpen {
        active: bool,
    },
    SetAutoSave {
        mode: AutoSaveMode,
    },
    FeedbackStatus,
    FeedbackCheck {
        #[serde(default)]
        manual: bool,
    },
    FeedbackPreference {
        enabled: bool,
    },
    FeedbackDismiss {
        version: String,
    },
    Diagnostics,
    ConversationExport {
        workspace_key: String,
        ids: Vec<String>,
        #[serde(default)]
        #[ts(optional)]
        path: Option<PathBuf>,
        #[serde(default)]
        #[ts(optional)]
        expected_revision: Option<String>,
    },
    DiagnosticsExport {
        path: PathBuf,
        report: Value,
        #[serde(default)]
        #[ts(optional)]
        expected_revision: Option<String>,
    },
}

impl AppRequest {
    pub(crate) const OPS: &[&str] = &[
        "prepareOpen",
        "setAutoSave",
        "feedbackStatus",
        "feedbackCheck",
        "feedbackPreference",
        "feedbackDismiss",
        "diagnostics",
        "conversationExport",
        "diagnosticsExport",
    ];
    pub(crate) fn meta(&self) -> Meta {
        match self {
            Self::PrepareOpen { .. }
            | Self::SetAutoSave { .. }
            | Self::FeedbackStatus
            | Self::FeedbackCheck { .. }
            | Self::FeedbackPreference { .. }
            | Self::FeedbackDismiss { .. }
            | Self::Diagnostics
            | Self::ConversationExport { .. }
            | Self::DiagnosticsExport { .. } => Meta::new(Read),
        }
    }
}

impl Host {
    pub(crate) async fn app_request(&self, request: AppRequest) -> Result<Value> {
        match request {
            AppRequest::PrepareOpen { active } => {
                if !active {
                    self.native.lock().await.prepare_open(false);
                } else if let Ok(mut native) = self.native.try_lock() {
                    native.prepare_open(true);
                }
                Ok(Value::Null)
            }
            AppRequest::SetAutoSave { mode } => {
                self.set_auto_save_mode(mode).await?;
                crate::value(mode)
            }
            AppRequest::FeedbackStatus => Ok(self.feedback.lock().await.status()),
            AppRequest::FeedbackCheck { manual } => {
                Ok(self.feedback.lock().await.check(manual).await)
            }
            AppRequest::FeedbackPreference { enabled } => {
                self.feedback.lock().await.preference(enabled)
            }
            AppRequest::FeedbackDismiss { version } => self.feedback.lock().await.dismiss(version),
            AppRequest::Diagnostics => Ok(self.diagnostics().await),
            AppRequest::ConversationExport {
                workspace_key,
                ids,
                path,
                expected_revision,
            } => {
                self.conversation_export(workspace_key, ids, path, expected_revision)
                    .await
            }
            AppRequest::DiagnosticsExport {
                path,
                report,
                expected_revision,
            } => self.diagnostics_export(path, report, expected_revision),
        }
    }
}
