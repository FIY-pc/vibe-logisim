//! Command-line and stdio bindings for a local circuit workspace.
//! The desktop host and these transports share the circuit services directly.
mod envelope;
mod inspect;
pub mod ipc;
mod stdio;
pub mod workspace;

pub use inspect::run_read_only;
pub use stdio::serve_stdio;
pub use vibe_circuit_services::{Error, Experiments, Workspace, fragment, package, run};
