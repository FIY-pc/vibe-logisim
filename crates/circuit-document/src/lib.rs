//! Documents and editing independent of desktop, simulation, and AI runtimes.
pub mod button;
pub mod display;
mod document;
mod editing;
mod file;
pub mod history;
mod journal;
mod junction;
pub mod mouse;
mod patch;
mod revision;
mod session;
mod splice;
pub mod symbol;
mod workspace;
pub use document::*;
pub use file::{FileReplacement, FileStamp};
pub use journal::flush as flush_journals;
pub use revision::{CircuitChange, CircuitHeader, CircuitIds, Revision, WireEdit};
use serde::Serialize;
pub use symbol::{SymbolDraft, SymbolPort, SymbolShape};
pub use workspace::*;

/// File parsing diagnostics keep the original desktop message on the wire.
/// SDK callers can report the same cause and location without parsing it.
#[derive(Debug, thiserror::Error, Serialize)]
#[error("{message}")]
#[serde(transparent)]
pub struct FileFormatError {
    message: String,
    #[serde(skip)]
    pub xml_line: Option<usize>,
    #[serde(skip)]
    pub english_detail: String,
}

#[derive(Debug, thiserror::Error, Serialize)]
#[serde(tag = "code", content = "message", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Error {
    #[error("{0}")]
    InvalidDocument(String),
    #[error("{0}")]
    #[serde(rename = "INVALID_DOCUMENT")]
    InvalidFile(FileFormatError),
    #[error("{0}")]
    InvalidCommand(String),
    #[error("电路已改变，请重新读取后再修改")]
    StaleRevision,
    #[error("源文件已被其他程序修改，请先重新载入或另存为")]
    ExternalChange,
    #[error("{0}")]
    Io(String),
    #[error("找不到文档")]
    DocumentNotFound,
}
impl Error {
    fn invalid_file(message: impl Into<String>, english: impl Into<String>) -> Self {
        Self::InvalidFile(FileFormatError {
            message: message.into(),
            xml_line: None,
            english_detail: english.into(),
        })
    }
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e.to_string())
    }
}
pub type Result<T> = std::result::Result<T, Error>;
pub fn digest(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

mod folder;
pub use folder::*;

pub fn edit_schema() -> serde_json::Value {
    serde_json::to_value(schemars::schema_for!(Edit)).expect("Edit has a JSON schema")
}
