//! One failure shape for every host request, on every transport.
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Machine-readable failure classes. Every variant is produced somewhere in the
/// host; add one together with the code that raises it. The window and the AI
/// runtime receive them as `SCREAMING_SNAKE_CASE` strings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    // Documents
    InvalidDocument,
    InvalidCommand,
    StaleRevision,
    ExternalChange,
    Io,
    DocumentNotFound,
    // Simulation
    PeripheralInterface,
    PeripheralChanged,
    PeripheralNotReady,
    InputNotOperable,
    InputOutside,
    InputFormat,
    Oscillating,
    FrequencyRange,
    NotRam,
    RamNeedsRun,
    MemoryAddress,
    MemoryWidth,
    MemoryWordChanged,
    RomIsolate,
    TracePort,
    TraceLimit,
    TraceChanged,
    InstanceNotReady,
    PathTooDeep,
    NotSubcircuit,
    DuplicateId,
    ComponentAmbiguous,
    ComponentMissing,
    ParentInput,
    UnknownCircuit,
    SessionEnded,
    StartTimeout,
    StartFailed,
    Unresponsive,
    ClockFailure,
    // General
    InvalidInput,
    NotAllowed,
    RecoveryFailed,
    RuntimeUnavailable,
    ProcessExit,
    Timeout,
    DependencyChanged,
    Internal,
    Unknown,
}

/// A failed request. `message` is the user-facing text; `hint` says how to
/// correct the request; `retryable` means repeating the unchanged request may
/// succeed; `context` carries machine data such as positions or object ids.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, ts_rs::TS)]
pub struct HostError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hint: Option<String>,
    #[serde(default)]
    pub retryable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub context: Option<Value>,
}

impl HostError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            hint: None,
            retryable: matches!(code, ErrorCode::Timeout | ErrorCode::ProcessExit),
            context: None,
        }
    }
    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }
    pub fn with_context(mut self, context: Value) -> Self {
        self.context = Some(context);
        self
    }
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for HostError {}

impl From<vibe_logisim_runtime::simulation::Code> for ErrorCode {
    fn from(code: vibe_logisim_runtime::simulation::Code) -> Self {
        use vibe_logisim_runtime::simulation::Code as C;
        match code {
            C::PeripheralInterface => Self::PeripheralInterface,
            C::PeripheralChanged => Self::PeripheralChanged,
            C::PeripheralNotReady => Self::PeripheralNotReady,
            C::InputNotOperable => Self::InputNotOperable,
            C::InputOutside => Self::InputOutside,
            C::InputFormat => Self::InputFormat,
            C::Oscillating => Self::Oscillating,
            C::FrequencyRange => Self::FrequencyRange,
            C::NotRam => Self::NotRam,
            C::RamNeedsRun => Self::RamNeedsRun,
            C::MemoryAddress => Self::MemoryAddress,
            C::MemoryWidth => Self::MemoryWidth,
            C::MemoryWordChanged => Self::MemoryWordChanged,
            C::RomIsolate => Self::RomIsolate,
            C::TracePort => Self::TracePort,
            C::TraceLimit => Self::TraceLimit,
            C::TraceChanged => Self::TraceChanged,
            C::InstanceNotReady => Self::InstanceNotReady,
            C::PathTooDeep => Self::PathTooDeep,
            C::NotSubcircuit => Self::NotSubcircuit,
            C::DuplicateId => Self::DuplicateId,
            C::ComponentAmbiguous => Self::ComponentAmbiguous,
            C::ComponentMissing => Self::ComponentMissing,
            C::ParentInput => Self::ParentInput,
            C::UnknownCircuit => Self::UnknownCircuit,
            C::SessionEnded => Self::SessionEnded,
            C::StartTimeout => Self::StartTimeout,
            C::StartFailed => Self::StartFailed,
            C::RuntimeUnavailable => Self::RuntimeUnavailable,
            C::Unresponsive => Self::Unresponsive,
            C::ClockFailure => Self::ClockFailure,
            C::Internal => Self::Internal,
        }
    }
}

impl From<vibe_logisim_runtime::simulation::SimError> for HostError {
    fn from(error: vibe_logisim_runtime::simulation::SimError) -> Self {
        let failure = Self::new(error.code.into(), error.message);
        match error.fallback_target {
            Some(target) => failure.with_context(serde_json::json!({ "fallbackTarget": target })),
            None => failure,
        }
    }
}

impl From<vibe_circuit_document::Error> for HostError {
    fn from(error: vibe_circuit_document::Error) -> Self {
        use vibe_circuit_document::Error as E;
        let code = match &error {
            E::InvalidDocument(_) | E::InvalidFile(_) => ErrorCode::InvalidDocument,
            E::InvalidCommand(_) => ErrorCode::InvalidCommand,
            E::StaleRevision => ErrorCode::StaleRevision,
            E::ExternalChange => ErrorCode::ExternalChange,
            E::Io(_) => ErrorCode::Io,
            E::DocumentNotFound => ErrorCode::DocumentNotFound,
        };
        Self::new(code, error.to_string())
    }
}

impl From<std::io::Error> for HostError {
    fn from(error: std::io::Error) -> Self {
        Self::new(ErrorCode::Io, error.to_string())
    }
}

/// Text errors from code that has not been given codes yet. The fixed document
/// texts map exactly; the rest fall into the diagnostics buckets.
impl From<String> for HostError {
    fn from(message: String) -> Self {
        use crate::app::diagnostics::Failure;
        let code = match message.as_str() {
            "电路已改变，请重新读取后再修改" => ErrorCode::StaleRevision,
            "源文件已被其他程序修改，请先重新载入或另存为" => {
                ErrorCode::ExternalChange
            }
            "找不到文档" => ErrorCode::DocumentNotFound,
            text => match crate::app::diagnostics::classify(text) {
                Failure::Timeout => ErrorCode::Timeout,
                Failure::ProcessExit => ErrorCode::ProcessExit,
                Failure::RuntimeUnavailable => ErrorCode::RuntimeUnavailable,
                Failure::Dependency => ErrorCode::DependencyChanged,
                Failure::SourceChanged => ErrorCode::StaleRevision,
                Failure::InvalidInput => ErrorCode::InvalidInput,
                Failure::Storage => ErrorCode::Io,
                Failure::Unavailable => ErrorCode::Unknown,
            },
        };
        Self::new(code, message)
    }
}

impl From<&str> for HostError {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wire_shape_is_stable() {
        let error = HostError::new(ErrorCode::StaleRevision, "电路已改变，请重新读取后再修改");
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({"code":"STALE_REVISION","message":"电路已改变，请重新读取后再修改","retryable":false})
        );
        assert_eq!(
            serde_json::to_value(ErrorCode::DocumentNotFound).unwrap(),
            "DOCUMENT_NOT_FOUND"
        );
        assert_eq!(serde_json::to_value(ErrorCode::Io).unwrap(), "IO");
    }
    #[test]
    fn file_parse_errors_keep_the_document_and_host_wire_formats() {
        let invalid = vibe_circuit_document::Document::from_bytes(
            "test.circ".into(),
            None,
            "<project>\n<计数器>".as_bytes().to_vec(),
            true,
        )
        .err()
        .expect("the second tag is not closed");
        let message = "XML 格式错误（第 2 行）：<计数器> 没有结束标签";
        assert_eq!(
            serde_json::to_value(&invalid).unwrap(),
            serde_json::json!({"code":"INVALID_DOCUMENT","message":message})
        );
        assert_eq!(
            serde_json::to_value(HostError::from(invalid)).unwrap(),
            serde_json::json!({"code":"INVALID_DOCUMENT","message":message,"retryable":false})
        );
    }
    #[test]
    fn text_errors_keep_their_message() {
        let stale = HostError::from(vibe_circuit_document::Error::StaleRevision.to_string());
        assert_eq!(stale.code, ErrorCode::StaleRevision);
        let exited = HostError::from("Logisim 启动握手前退出");
        assert_eq!(exited.code, ErrorCode::ProcessExit);
        assert!(exited.retryable);
        assert_eq!(exited.message, "Logisim 启动握手前退出");
        assert_eq!(HostError::from("请先打开电路").code, ErrorCode::Unknown);
    }
}
